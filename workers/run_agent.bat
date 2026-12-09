@echo off
setlocal
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  echo Create the environment first: py -m venv .venv
  echo Then install dependencies: .venv\Scripts\python -m pip install -r requirements.txt
  exit /b 1
)
if not exist ".env" (
  echo Missing workers\.env. Copy .env.example to .env and configure secrets first.
  exit /b 1
)
.venv\Scripts\python.exe worker_agent.py
exit /b %ERRORLEVEL%
