# Local Python workers

These scripts are copied from the three uploaded Python files. The Python source was kept intact; only filenames and their folder location were normalized so the shared import works.

## Processing order

1. **Sub Mapping** fills Subject -> Topic -> Subtopic IDs in `previous_year_questions`.
2. **Qwen** then fills Learning Unit -> Question Pattern for PYQs that already have a `subtopic_id`.

Run them sequentially with `run_both.bat`. Do not run both simultaneously: Qwen intentionally selects rows that already have a subtopic, so it may skip rows while Sub Mapping is still assigning subtopics.

## Windows setup

From this directory:

```powershell
py -3.11 -m venv .venv
.venv\\Scripts\\python.exe -m pip install --upgrade pip
.venv\\Scripts\\python.exe -m pip install -r requirements.txt
Copy-Item .env.example .env
notepad .env
```

Set `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and at least one provider configuration in `.env`. The example uses Groq; add further provider entries by extending `AI_PROVIDERS` and setting each provider's environment variables using the router's `<PROVIDER>_BASE_URL`, `_MODEL`, and `_API_KEY` convention.

## Run one workflow

```powershell
.\\run_sub_mapping.bat --limit 10
.\\run_qwen.bat
```

Start the local agent in a separate terminal so the AI Control Center can send it commands:

```powershell
.\\run_agent.bat
```

Keep this agent running while using the dashboard. Configure the same `WORKER_ID` in the dashboard server environment. Set a random control token of at least 32 characters as `OPS_CONTROL_TOKEN` in the dashboard server environment; enter that token in the AI Control Center. Never use the Supabase service-role key as the dashboard control token.

The agent supports start Sub Mapping, start Qwen, start both sequentially, pause, resume and stop. Pause/resume are process-level controls for the current Python processor. Stopping terminates the active processor; completed database writes remain committed.

Or run the full pipeline:

```powershell
.\\run_both.bat
```

Sub Mapping accepts `--limit`, `--id`, and `--workers`. Qwen currently processes the full set returned by its existing query; its page size is controlled by `QWEN_PAGE_SIZE`.

## Important safety notes

- Both uploaded processors are configured for **live database writes**. Start with a small Sub Mapping limit and verify the resulting rows before a full run.
- The service-role key is privileged. Keep it only in this local `.env` file; never commit it or expose it in browser code.
- Logs are written under `workers/logs/`.
- The local agent polls the protected Supabase command queue using the service-role key. The Next.js server API requires a separate OPS_CONTROL_TOKEN; the browser never receives the service-role key.
- Do not expose the agent's service-role key or the dashboard control token. The worker accepts only fixed action names, not arbitrary shell commands.
- The Subject/Topic/Subtopic and Learning Unit/Question Pattern workflows remain separate; this integration does not alter their database mapping rules.
