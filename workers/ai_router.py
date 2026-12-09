"""Reusable, environment-driven AI router for OpenAI-compatible chat APIs.

All provider/model/endpoint/key/quota/request settings are loaded from .env.
The scheduler rotates across eligible API keys/providers by current normalized
capacity; AI_PROVIDER_ORDER and AI_PRIMARY_PROVIDER are intentionally ignored.
"""
from __future__ import annotations

import json
import logging
import os
import re
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from collections import deque
from dataclasses import dataclass, field
from typing import Any

import requests
from dotenv import load_dotenv
from pathlib import Path

# Load .env relative to this module, independent of the current working directory.
# Existing process environment variables take precedence.
load_dotenv(Path(__file__).resolve().parent / ".env", override=False)

log = logging.getLogger("ai_router")


class ConfigurationError(RuntimeError):
    pass


class ProviderError(RuntimeError):
    pass


def _str(name: str, default: str = "") -> str:
    return os.getenv(name, default).strip()


def _int(name: str, default: int) -> int:
    try:
        return int(_str(name, str(default)))
    except (TypeError, ValueError):
        return default


def _bool(name: str, default: bool = False) -> bool:
    raw = os.getenv(name)
    return default if raw is None else raw.strip().lower() in {"1", "true", "yes", "y", "on"}


def estimate_tokens(value: str) -> int:
    # Conservative character-based estimate. Provider usage replaces it when reported.
    return max(1, (len(value) + 2) // 3)


def extract_json(content: Any) -> dict[str, Any]:
    if isinstance(content, list):
        content = "".join(p.get("text", "") for p in content if isinstance(p, dict))
    if not isinstance(content, str) or not content.strip():
        raise ProviderError("Provider returned an empty response")
    try:
        value = json.loads(content)
    except json.JSONDecodeError:
        match = re.search(r"\{.*\}", content, flags=re.DOTALL)
        if not match:
            raise ProviderError("Provider response did not contain valid JSON")
        value = json.loads(match.group(0))
    if not isinstance(value, dict):
        raise ProviderError("Expected a JSON object from the provider")
    return value


@dataclass
class Reservation:
    token: str
    timestamp: float
    amount: int


class RollingRateLimiter:
    """Process-local rolling 60-second RPM/TPM accounting for one API key."""
    def __init__(self, name: str, rpm: int, tpm: int, safety: int = 0):
        self.name = name
        self.rpm_limit = max(1, rpm)
        self.tpm_limit = max(0, tpm)
        self.tpm_budget = max(1, tpm - max(0, safety)) if tpm > 0 else None
        self.requests: deque[float] = deque()
        self.reservations: deque[Reservation] = deque()
        self.cooldown_until = 0.0
        self.lock = threading.Lock()

    def _prune(self, now: float) -> None:
        while self.requests and now - self.requests[0] >= 60:
            self.requests.popleft()
        while self.reservations and now - self.reservations[0].timestamp >= 60:
            self.reservations.popleft()

    def snapshot(self, amount: int = 0, now: float | None = None) -> tuple[bool, float, float]:
        now = now or time.time()
        with self.lock:
            self._prune(now)
            rpm_load = len(self.requests) / self.rpm_limit
            used = sum(x.amount for x in self.reservations)
            tpm_load = (used / self.tpm_budget) if self.tpm_budget else 0.0
            wait_rpm = max(0.0, 60 - (now - self.requests[0])) if len(self.requests) >= self.rpm_limit else 0.0
            wait_tpm = 0.0
            if self.tpm_budget and used + max(0, amount) > self.tpm_budget:
                # Find the earliest rolling-window expiry that frees enough tokens
                # for this complete request reservation, not merely the first expiry.
                remaining = used
                wait_tpm = float("inf")
                for item in self.reservations:
                    remaining -= item.amount
                    candidate_wait = max(0.0, 60 - (now - item.timestamp))
                    if remaining + max(0, amount) <= self.tpm_budget:
                        wait_tpm = candidate_wait
                        break
            wait = max(wait_rpm, wait_tpm, self.cooldown_until - now, 0.0)
            return wait <= 0, max(rpm_load, tpm_load), wait

    def reserve(self, amount: int) -> Reservation:
        with self.lock:
            now = time.time()
            self._prune(now)
            if self.tpm_budget and amount > self.tpm_budget:
                raise ProviderError(f"{self.name}: reservation {amount} exceeds safe TPM {self.tpm_budget}")
            used = sum(x.amount for x in self.reservations)
            if len(self.requests) >= self.rpm_limit or (self.tpm_budget and used + amount > self.tpm_budget) or now < self.cooldown_until:
                raise ProviderError(f"{self.name}: capacity currently unavailable")
            item = Reservation(uuid.uuid4().hex, now, amount)
            self.requests.append(now)
            self.reservations.append(item)
            return item

    def reconcile(self, reservation: Reservation, actual: int | None) -> None:
        if actual is None:
            return  # Keep conservative reservation when provider omits usage.
        with self.lock:
            for item in self.reservations:
                if item.token == reservation.token:
                    item.amount = max(1, actual)
                    break

    def set_cooldown(self, seconds: float) -> None:
        with self.lock:
            self.cooldown_until = max(self.cooldown_until, time.time() + max(1.0, seconds))


@dataclass
class APIKey:
    alias: str
    secret: str = field(repr=False)
    limiter: RollingRateLimiter | None = None
    # Runtime scheduling signals. These are process-local and intentionally
    # separate from RPM/TPM accounting.
    active_requests: int = 0
    adaptive_limit: int = 1
    latency_ewma: float = 0.0
    successes: int = 0
    failures: int = 0
    runtime_lock: threading.Lock = field(default_factory=threading.Lock, repr=False)

    def try_acquire(self, ceiling: int) -> bool:
        with self.runtime_lock:
            if self.active_requests >= min(max(1, self.adaptive_limit), ceiling):
                return False
            self.active_requests += 1
            return True

    def release(self, ceiling: int, elapsed: float | None = None, success: bool = False,
                throttled: bool = False) -> None:
        with self.runtime_lock:
            self.active_requests = max(0, self.active_requests - 1)
            if elapsed is not None:
                self.latency_ewma = elapsed if self.latency_ewma <= 0 else (
                    0.8 * self.latency_ewma + 0.2 * elapsed
                )
            if success:
                self.successes += 1
                # Additive increase: cautiously open another in-flight slot
                # after two successful completions.
                if self.successes % 2 == 0:
                    self.adaptive_limit = min(ceiling, self.adaptive_limit + 1)
            else:
                self.failures += 1
                if throttled:
                    self.adaptive_limit = max(1, self.adaptive_limit // 2)

    def runtime_snapshot(self) -> tuple[int, int, float, int]:
        with self.runtime_lock:
            return self.active_requests, self.adaptive_limit, self.latency_ewma, self.failures


@dataclass
class Provider:
    name: str
    base_url: str
    model: str
    keys: list[APIKey]
    rpm: int
    tpm: int
    safety: int
    max_input: int
    max_output: int
    max_tokens_field: str
    json_mode: bool
    reasoning_effort: str
    api_path: str
    timeout: int
    extra_body: dict[str, Any]
    unknown_tpm: bool = False


class AIRouter:
    """Capacity-aware, provider-neutral router. Public API: complete_json()."""
    def __init__(self, forced_provider: str | None = None, logger: logging.Logger | None = None):
        self.logger = logger or log
        self.wait_enabled = _bool("AI_RATE_LIMIT_WAIT", True)
        try:
            self.input_token_safety_factor = float(_str("AI_INPUT_TOKEN_SAFETY_FACTOR", "1.15"))
        except ValueError:
            self.input_token_safety_factor = 1.15
        self.input_token_safety_factor = min(2.0, max(1.0, self.input_token_safety_factor))
        self.timeout_default = max(1, _int("AI_TIMEOUT", 120))
        # Phase 1: a bounded worker pool. Ten is the safe initial ceiling;
        # it can be lowered locally without changing provider configuration.
        self.max_workers = max(1, min(10, _int("AI_MAX_CONCURRENT_WORKERS", 10)))
        self._worker_slots = threading.BoundedSemaphore(self.max_workers)
        self._thread_local = threading.local()
        # Retain the legacy attribute for scripts that inspect router.session;
        # concurrent requests use thread-local sessions via _session().
        self.session = requests.Session()
        self.providers: list[Provider] = []
        self.forced_provider = forced_provider.lower() if forced_provider else None
        self._tie_cursor = 0
        self._tie_lock = threading.Lock()
        names = [x.strip().lower() for x in _str("AI_PROVIDERS", "").split(",") if x.strip()]
        if not names:
            # Convenience discovery: every AI_<NAME>_BASE_URL with enabled=true.
            names = sorted({m.group(1).lower() for key in os.environ for m in [re.fullmatch(r"AI_([A-Z0-9]+)_BASE_URL", key)] if m})
        for name in names:
            p = self._load_provider(name)
            if p:
                self.providers.append(p)
        if not self.providers:
            raise ConfigurationError("No AI providers configured. Add AI_PROVIDERS and AI_<PROVIDER> settings to .env")
        if self.forced_provider and self.forced_provider not in {p.name for p in self.providers}:
            raise ConfigurationError(f"Requested provider '{self.forced_provider}' is not enabled/configured")
        for p in self.providers:
            safe_tpm = str(max(1, p.tpm - p.safety)) if p.tpm else "UNKNOWN (not enforced)"
            self.logger.info("AI provider ready | %s | model=%s | keys=%d | RPM/key=%d | safe TPM/key=%s | input cap=%s | output cap=%d",
                             p.name, p.model, len(p.keys), p.rpm, safe_tpm, p.max_input or "unset", p.max_output)

    def _load_provider(self, name: str) -> Provider | None:
        prefix = f"AI_{name.upper()}_"
        if not _bool(prefix + "ENABLED", True):
            self.logger.info("AI provider disabled: %s", name)
            return None
        base = _str(prefix + "BASE_URL")
        model = _str(prefix + "MODEL")
        if not base or not model:
            self.logger.warning("Skipping %s: BASE_URL or MODEL missing", name)
            return None
        raw_keys: list[tuple[str, str]] = []
        packed = _str(prefix + "API_KEYS")
        if packed:
            raw_keys.extend((f"{name}_API_KEYS_{i}", v.strip()) for i, v in enumerate(packed.split(","), 1) if v.strip())
        for i in range(1, 51):
            suffix = "" if i == 1 else f"_{i}"
            value = _str(prefix + f"API_KEY{suffix}")
            if value and not value.lower().startswith(("your_", "replace_")):
                raw_keys.append((f"{name}_API_KEY{suffix}", value))
        unique: list[APIKey] = []
        seen: set[str] = set()
        for alias, secret in raw_keys:
            if secret not in seen:
                unique.append(APIKey(alias, secret))
                seen.add(secret)
        if not unique:
            self.logger.warning("Skipping %s: no API keys configured", name)
            return None
        rpm = max(1, _int(prefix + "RPM_LIMIT", 10))
        tpm = max(0, _int(prefix + "TPM_LIMIT", 0))
        safety = max(0, _int(prefix + "TPM_SAFETY_BUFFER", 0))
        max_input = max(0, _int(prefix + "MAX_INPUT_TOKENS", 0))
        max_output = max(1, _int(prefix + "MAX_OUTPUT_TOKENS", 1000))
        max_field = _str(prefix + "MAX_TOKENS_FIELD", "max_tokens")
        json_mode = _bool(prefix + "JSON_MODE", True)
        reasoning = _str(prefix + "REASONING_EFFORT")
        api_path = _str(prefix + "API_PATH", "/chat/completions")
        timeout = max(1, _int(prefix + "TIMEOUT", self.timeout_default))
        try:
            extra_body = json.loads(_str(prefix + "EXTRA_BODY_JSON", "{}"))
            if not isinstance(extra_body, dict):
                raise ValueError("must be a JSON object")
        except ValueError as exc:
            raise ConfigurationError(f"{prefix}EXTRA_BODY_JSON must be a JSON object: {exc}") from exc
        for key in unique:
            key.limiter = RollingRateLimiter(f"{name}/{key.alias}", rpm, tpm, safety)
        return Provider(name, base, model, unique, rpm, tpm, safety, max_input, max_output,
                        max_field, json_mode, reasoning, api_path, timeout, extra_body, tpm <= 0)

    def _reservation_size(self, prompt_tokens: int, max_output: int) -> int:
        """Reserve estimated input (with a configurable margin) plus requested output."""
        safe_input = int(prompt_tokens * self.input_token_safety_factor + 0.999)
        return safe_input + max_output

    def _eligible_slots(self, prompt_tokens: int, reservation: int = 0) -> tuple[list[tuple[float, Provider, APIKey]], list[tuple[float, Provider, APIKey]]]:
        ready: list[tuple[float, Provider, APIKey]] = []
        waiting: list[tuple[float, Provider, APIKey]] = []
        for provider in self.providers:
            if self.forced_provider and provider.name != self.forced_provider:
                continue
            if provider.max_input and prompt_tokens > provider.max_input:
                continue
            for key in provider.keys:
                assert key.limiter is not None
                needed = reservation or self._reservation_size(prompt_tokens, provider.max_output)
                if key.limiter.tpm_budget and needed > key.limiter.tpm_budget:
                    continue
                active, adaptive_limit, latency, failures = key.runtime_snapshot()
                if active >= min(adaptive_limit, self.max_workers):
                    wait_hint = max(0.2, min(latency if latency > 0 else 0.5, 5.0))
                    waiting.append((wait_hint, provider, key))
                    continue
                ok, load, wait = key.limiter.snapshot(needed)
                # Phase 2: combine quota load, in-flight pressure, observed
                # latency, and a small failure penalty. Lower scores win.
                latency_penalty = min(latency / 10.0, 2.0) if latency > 0 else 0.0
                concurrency_pressure = active / max(1, adaptive_limit)
                failure_penalty = min(failures * 0.02, 0.5)
                score = load + concurrency_pressure + latency_penalty + failure_penalty
                slot = (score, provider, key)
                (ready if ok else waiting).append(slot if ok else (wait, provider, key))
        if ready:
            with self._tie_lock:
                cursor = self._tie_cursor
            n = len(ready)
            ready.sort(key=lambda x: (x[0], (cursor + hash(x[1].name + x[2].alias)) % max(1, n)))
        return ready, waiting

    def _session(self) -> requests.Session:
        # requests.Session is not guaranteed to be safe for concurrent mutation.
        # Give each executor thread its own persistent connection pool.
        session = getattr(self._thread_local, "session", None)
        if session is None:
            session = requests.Session()
            self._thread_local.session = session
        return session

    @staticmethod
    def _rate_limit_headers(headers: Any) -> dict[str, str]:
        names = (
            "x-ratelimit-limit-requests",
            "x-ratelimit-limit-tokens",
            "x-ratelimit-remaining-requests",
            "x-ratelimit-remaining-tokens",
            "x-ratelimit-reset-requests",
            "x-ratelimit-reset-tokens",
            "retry-after",
        )
        return {name: str(headers.get(name)) for name in names if headers.get(name) is not None}

    def _send(self, provider: Provider, key: APIKey, system: str, user: str, prompt_tokens: int, reservation_size: int) -> dict[str, Any]:
        assert key.limiter is not None
        if not self._worker_slots.acquire(timeout=provider.timeout):
            raise ProviderError("Global AI worker capacity is busy")
        key_acquired = False
        started = time.monotonic()
        throttled = False
        success = False
        try:
            if not key.try_acquire(self.max_workers):
                raise ProviderError(f"{provider.name}/{key.alias}: adaptive concurrency limit reached")
            key_acquired = True
            reservation = key.limiter.reserve(reservation_size)
            payload: dict[str, Any] = {
                "model": provider.model,
                "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
                provider.max_tokens_field: provider.max_output,
            }
            payload.update(provider.extra_body)
            if provider.json_mode:
                payload.setdefault("response_format", {"type": "json_object"})
            if provider.reasoning_effort:
                payload.setdefault("reasoning_effort", provider.reasoning_effort)
            url = provider.base_url.rstrip("/") + "/" + provider.api_path.strip("/")
            response = self._session().post(
                url,
                headers={"Authorization": f"Bearer {key.secret}", "Content-Type": "application/json"},
                json=payload,
                timeout=provider.timeout,
            )
            elapsed = time.monotonic() - started
            if response.status_code == 429:
                throttled = True
                try:
                    wait = float(response.headers.get("retry-after", "5"))
                except (TypeError, ValueError):
                    wait = 5.0
                key.limiter.set_cooldown(wait)
                raise ProviderError(f"{provider.name}/{key.alias} rate-limited; cooldown={wait:.0f}s")
            if response.status_code in (401, 403):
                key.limiter.set_cooldown(3600)
                raise ProviderError(f"{provider.name}/{key.alias} authentication rejected (HTTP {response.status_code})")
            if not response.ok:
                raise ProviderError(f"{provider.name} HTTP {response.status_code}: {response.text[:400]}")
            try:
                data = response.json()
                message = data["choices"][0]["message"]
                result = extract_json(message.get("content"))
            except (ValueError, KeyError, IndexError, TypeError) as exc:
                raise ProviderError(f"{provider.name} invalid response: {exc}") from exc
            usage = data.get("usage") or {}
            actual_prompt = usage.get("prompt_tokens", usage.get("input_tokens"))
            actual_completion = usage.get("completion_tokens", usage.get("output_tokens"))
            actual_total = usage.get("total_tokens")
            if actual_total is None and (actual_prompt is not None or actual_completion is not None):
                actual_total = int(actual_prompt or 0) + int(actual_completion or 0)

            # Reconcile only when the provider reports usable token usage.
            key.limiter.reconcile(
                reservation,
                int(actual_total) if actual_total is not None else None
            )
            success = True
            self.logger.info(
                "AI request success | provider=%s | model=%s | key=%s | "
                "estimated_input=%d | reserved_total=%d | prompt_tokens=%s | "
                "completion_tokens=%s | total_tokens=%s | rate_headers=%s | %.2fs",
                provider.name, provider.model, key.alias, prompt_tokens, reservation_size,
                actual_prompt if actual_prompt is not None else "not-reported",
                actual_completion if actual_completion is not None else "not-reported",
                actual_total if actual_total is not None else "not-reported",
                self._rate_limit_headers(response.headers), elapsed
            )
            return result
        except requests.RequestException as exc:
            raise ProviderError(f"{provider.name} network error: {exc}") from exc
        finally:
            elapsed = time.monotonic() - started
            if key_acquired:
                key.release(self.max_workers, elapsed=elapsed, success=success, throttled=throttled)
            self._worker_slots.release()

    def complete_json(self, system_prompt: str, user_prompt: str) -> dict[str, Any]:
        combined = system_prompt + "\n" + user_prompt
        input_tokens = estimate_tokens(combined)
        errors: list[str] = []
        attempted: set[tuple[str, str]] = set()
        while True:
            candidates = [(p, k) for p in self.providers for k in p.keys
                          if (not self.forced_provider or p.name == self.forced_provider)
                          and (not p.max_input or input_tokens <= p.max_input)]
            if not candidates:
                caps = ", ".join(f"{p.name}:{p.max_input or 'unset'}" for p in self.providers)
                raise ProviderError(f"No configured provider accepts estimated input {input_tokens} tokens (input caps: {caps})")
            # Each candidate gets one attempt per call; failed slots are excluded while others are tried.
            ready, waiting = self._eligible_slots(input_tokens, 0)
            ready = [x for x in ready if (x[1].name, x[2].alias) not in attempted]
            if ready:
                _, provider, key = ready[0]
                attempted.add((provider.name, key.alias))
                reservation_size = self._reservation_size(input_tokens, provider.max_output)
                try:
                    result = self._send(provider, key, system_prompt, user_prompt, input_tokens, reservation_size)
                    self._tie_cursor += 1
                    return result
                except ProviderError as exc:
                    errors.append(str(exc))
                    self.logger.warning("AI slot failed; rotating to another slot: %s", exc)
                    # A 429 key becomes eligible again after its Retry-After cooldown.
                    # Keep it in the waiting pool so the router can wait if every route is throttled.
                    if ("rate-limited" in str(exc)
                            or "adaptive concurrency limit reached" in str(exc)
                            or "Global AI worker capacity is busy" in str(exc)):
                        attempted.discard((provider.name, key.alias))
                        time.sleep(0.1)
                    continue
            # No ready slot: if all usable slots were attempted, or all are cooling down, wait for next capacity window.
            remaining_waits = []
            for p, k in candidates:
                if (p.name, k.alias) in attempted:
                    continue
                assert k.limiter is not None
                needed = self._reservation_size(input_tokens, p.max_output)
                if k.limiter.tpm_budget and needed > k.limiter.tpm_budget:
                    continue
                active, adaptive_limit, latency, _ = k.runtime_snapshot()
                if active >= min(adaptive_limit, self.max_workers):
                    remaining_waits.append(max(0.2, min(latency if latency > 0 else 0.5, 5.0)))
                    continue
                ok, _, wait = k.limiter.snapshot(needed)
                if not ok:
                    remaining_waits.append(wait)
            if remaining_waits and self.wait_enabled:
                delay = min(remaining_waits)
                self.logger.warning("All unattempted AI keys are at capacity; waiting %.1fs for next slot", delay)
                time.sleep(max(0.2, delay + 0.1))
                continue
            details = " | ".join(errors[-12:]) or "All eligible keys are at capacity or already attempted"
            raise ProviderError("All eligible AI routes failed: " + details)


    def complete_json_batch(self, requests_to_run: list[tuple[str, str]], max_workers: int | None = None) -> list[dict[str, Any]]:
        """Run (system_prompt, user_prompt) pairs concurrently, preserving input order.

        The executor ceiling is always bounded by AI_MAX_CONCURRENT_WORKERS
        (default 10). Each task still uses complete_json(), so existing provider
        fallback, JSON parsing, and call sites remain compatible.
        """
        if not requests_to_run:
            return []
        worker_count = max(1, min(self.max_workers, max_workers or self.max_workers, len(requests_to_run)))
        with ThreadPoolExecutor(max_workers=worker_count, thread_name_prefix="ai-router") as pool:
            futures = [
                pool.submit(self.complete_json, system_prompt, user_prompt)
                for system_prompt, user_prompt in requests_to_run
            ]
            return [future.result() for future in futures]

# Compatibility alias for existing scripts importing ProviderRouter.
ProviderRouter = AIRouter