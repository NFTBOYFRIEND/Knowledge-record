"""Local Windows worker agent for the Mock Madness AI Control Center.

The agent polls a locked-down Supabase command table. It can launch only the
three approved processors; it never executes arbitrary command strings.
"""
from __future__ import annotations

import json
import logging
import os
import socket
import subprocess
import sys
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import psutil
from dotenv import load_dotenv
from supabase import create_client

ROOT = Path(__file__).resolve().parent
load_dotenv(ROOT / ".env")
LOG_DIR = ROOT / "logs"
LOG_DIR.mkdir(exist_ok=True)

logging.basicConfig(
    level=os.getenv("WORKER_LOG_LEVEL", "INFO").upper(),
    format="%(asctime)s %(levelname)s %(message)s",
    handlers=[
        logging.FileHandler(LOG_DIR / "worker_agent.log", encoding="utf-8"),
        logging.StreamHandler(sys.stdout),
    ],
)
log = logging.getLogger("worker-agent")

SUPABASE_URL = os.getenv("SUPABASE_URL", "").strip()
SUPABASE_KEY = os.getenv("SUPABASE_SERVICE_ROLE_KEY", "").strip()
WORKER_ID = os.getenv("WORKER_ID", socket.gethostname()).strip()
POLL_SECONDS = max(1, float(os.getenv("WORKER_POLL_SECONDS", "2")))
HEARTBEAT_SECONDS = max(3, float(os.getenv("WORKER_HEARTBEAT_SECONDS", "5")))

ACTIONS = {
    "start_sub_mapping": ["sub_mapping.py"],
    "start_qwen": ["qwen.py"],
    "start_both": ["sub_mapping.py", "qwen.py"],
}

class LocalWorker:
    def __init__(self) -> None:
        if not SUPABASE_URL or not SUPABASE_KEY:
            raise RuntimeError("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required in workers/.env")
        self.db = create_client(SUPABASE_URL, SUPABASE_KEY)
        self.lock = threading.RLock()
        self.job_thread: threading.Thread | None = None
        self.child: subprocess.Popen[str] | None = None
        self.active_command_id: str | None = None
        self.active_action: str | None = None
        self.status = "idle"
        self.last_error: str | None = None
        self.started_at: str | None = None
        self.stop_requested = False

    def _heartbeat(self) -> None:
        with self.lock:
            payload = {
                "worker_id": WORKER_ID,
                "hostname": socket.gethostname(),
                "process_id": os.getpid(),
                "status": self.status,
                "active_command_id": self.active_command_id,
                "active_action": self.active_action,
                "active_started_at": self.started_at,
                "last_seen_at": datetime.now(timezone.utc).isoformat(),
                "details": {"python": sys.version.split()[0], "last_error": self.last_error},
                "updated_at": datetime.now(timezone.utc).isoformat(),
            }
        self.db.table("ai_worker_heartbeats").upsert(payload, on_conflict="worker_id").execute()

    def _claim_next(self) -> dict[str, Any] | None:
        response = (
            self.db.table("ai_worker_commands")
            .select("*")
            .eq("worker_id", WORKER_ID)
            .eq("status", "pending")
            .order("requested_at")
            .limit(1)
            .execute()
        )
        rows = response.data or []
        if not rows:
            return None
        command = rows[0]
        requested_at = datetime.fromisoformat(command["requested_at"].replace("Z", "+00:00"))
        if (datetime.now(timezone.utc) - requested_at).total_seconds() > 120:
            self.db.table("ai_worker_commands").update({
                "status": "cancelled",
                "completed_at": datetime.now(timezone.utc).isoformat(),
                "error": "Command expired before the local worker claimed it.",
            }).eq("id", command["id"]).eq("status", "pending").execute()
            return None
        claimed = (
            self.db.table("ai_worker_commands")
            .update({"status": "claimed", "claimed_at": datetime.now(timezone.utc).isoformat()})
            .eq("id", command["id"])
            .eq("status", "pending")
            .execute()
        )
        return claimed.data[0] if claimed.data else None

    def _finish_command(self, command_id: str, status: str, result: dict[str, Any] | None = None,
                        error: str | None = None) -> None:
        self.db.table("ai_worker_commands").update({
            "status": status,
            "completed_at": datetime.now(timezone.utc).isoformat(),
            "result": result,
            "error": error,
        }).eq("id", command_id).execute()

    def _set_status(self, status: str, error: str | None = None) -> None:
        with self.lock:
            self.status = status
            if error:
                self.last_error = error
            elif status in {"idle", "running"}:
                self.last_error = None

    def _run_scripts(self, command: dict[str, Any]) -> None:
        command_id = command["id"]
        action = command["action"]
        script_names = ACTIONS[action]
        args = command.get("args") or {}
        extra_args: list[str] = []
        if action == "start_sub_mapping" and isinstance(args.get("limit"), int):
            if 1 <= args["limit"] <= 10000:
                extra_args = ["--limit", str(args["limit"])]

        with self.lock:
            self.active_command_id = command_id
            self.active_action = action
            self.started_at = datetime.now(timezone.utc).isoformat()
            self.stop_requested = False
            self.last_error = None
        try:
            for index, script_name in enumerate(script_names, start=1):
                with self.lock:
                    if self.stop_requested:
                        break
                    self.status = "running"
                    self.active_action = action if len(script_names) == 1 else f"{action} ({index}/{len(script_names)}: {script_name})"
                script_path = ROOT / script_name
                if not script_path.exists():
                    raise FileNotFoundError(f"Missing processor: {script_path}")
                log_path = LOG_DIR / f"{Path(script_name).stem}_{command_id[:8]}.log"
                log.info("Starting %s (command %s)", script_name, command_id)
                with log_path.open("a", encoding="utf-8") as output:
                    child = subprocess.Popen(
                        [sys.executable, str(script_path), *extra_args],
                        cwd=ROOT,
                        stdout=output,
                        stderr=subprocess.STDOUT,
                        text=True,
                        creationflags=getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0),
                    )
                    with self.lock:
                        self.child = child
                    return_code = child.wait()
                with self.lock:
                    self.child = None
                    stopped = self.stop_requested
                if stopped:
                    break
                if return_code != 0:
                    raise RuntimeError(f"{script_name} exited with code {return_code}; see {log_path.name}")
                log.info("Completed %s", script_name)
                extra_args = []  # --limit applies only to the first workflow.
            result = {"action": action, "stopped": self.stop_requested, "scripts": script_names}
            self._finish_command(command_id, "completed", result=result)
        except Exception as exc:
            log.exception("Worker job failed")
            self._finish_command(command_id, "failed", error=str(exc))
            self._set_status("error", str(exc))
        finally:
            with self.lock:
                self.child = None
                self.active_command_id = None
                self.active_action = None
                self.started_at = None
                if self.status != "error":
                    self.status = "idle"
                self.stop_requested = False

    def _start(self, command: dict[str, Any]) -> None:
        if self.job_thread and self.job_thread.is_alive():
            self._finish_command(command["id"], "failed", error="A worker job is already active.")
            return
        action = command["action"]
        if action not in ACTIONS:
            self._finish_command(command["id"], "failed", error="Unsupported start action.")
            return
        self.job_thread = threading.Thread(target=self._run_scripts, args=(command,), daemon=True)
        self.job_thread.start()

    def _process_control(self, command: dict[str, Any]) -> None:
        action = command["action"]
        with self.lock:
            child = self.child
            active = bool(self.job_thread and self.job_thread.is_alive())
        if not active or child is None:
            self._finish_command(command["id"], "failed", error="No active processor to control.")
            return
        try:
            parent = psutil.Process(child.pid)
            processes = [parent, *parent.children(recursive=True)]
            if action == "pause":
                for process in processes:
                    try: process.suspend()
                    except psutil.NoSuchProcess: pass
                self._set_status("paused")
            elif action == "resume":
                for process in processes:
                    try: process.resume()
                    except psutil.NoSuchProcess: pass
                self._set_status("running")
            elif action == "stop":
                with self.lock:
                    self.stop_requested = True
                    self.status = "stopping"
                for process in reversed(processes):
                    try: process.terminate()
                    except psutil.NoSuchProcess: pass
                try: child.wait(timeout=8)
                except subprocess.TimeoutExpired:
                    for process in reversed(processes):
                        try: process.kill()
                        except psutil.NoSuchProcess: pass
            self._finish_command(command["id"], "completed", result={"action": action})
        except Exception as exc:
            self._finish_command(command["id"], "failed", error=str(exc))

    def run(self) -> None:
        log.info("Local worker online | worker_id=%s | host=%s", WORKER_ID, socket.gethostname())
        last_heartbeat = 0.0
        while True:
            try:
                now = time.monotonic()
                if now - last_heartbeat >= HEARTBEAT_SECONDS:
                    self._heartbeat()
                    last_heartbeat = now
                command = self._claim_next()
                if command:
                    log.info("Claimed command %s (%s)", command["id"], command["action"])
                    if command["action"] in ACTIONS:
                        self._start(command)
                    else:
                        self._process_control(command)
                time.sleep(POLL_SECONDS)
            except KeyboardInterrupt:
                log.info("Agent shutdown requested")
                self._set_status("offline")
                try: self._heartbeat()
                except Exception: pass
                break
            except Exception as exc:
                log.exception("Worker polling error: %s", exc)
                time.sleep(max(POLL_SECONDS, 5))

if __name__ == "__main__":
    LocalWorker().run()
