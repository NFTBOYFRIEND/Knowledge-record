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
echo [1/2] Running Subject -^> Topic -^> Subtopic mapping...
.venv\Scripts\python.exe sub_mapping.py
if errorlevel 1 (
  echo Sub Mapping failed. Qwen was not started.
  exit /b 1
)
echo [2/2] Running Learning Unit -^> Question Pattern mapping...
.venv\Scripts\python.exe qwen.py
exit /b %ERRORLEVEL%
