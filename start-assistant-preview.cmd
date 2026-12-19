@echo off
setlocal
cd /d "%~dp0admin-frontend" || exit /b 1
if exist "node_modules\.bin\vite.cmd" goto checkmodel
call npm ci
if errorlevel 1 goto failed
:checkmodel
echo Checking offline voice files. Missing files will be downloaded once.
rem The installer uses only the standard library. Prefer an interpreter with working TLS.
python -c "import ssl" >nul 2>&1
if not errorlevel 1 goto python
if exist "..\backend\.venv\Scripts\python.exe" (
  "..\backend\.venv\Scripts\python.exe" -c "import ssl" >nul 2>&1
  if not errorlevel 1 goto backendPython
)
if exist "..\.venv\Scripts\python.exe" (
  "..\.venv\Scripts\python.exe" -c "import ssl" >nul 2>&1
  if not errorlevel 1 goto projectPython
)
where py >nul 2>&1
if errorlevel 1 goto python
py -3 prepare_asr.py
if not errorlevel 1 goto preview
goto unavailable
:backendPython
"..\backend\.venv\Scripts\python.exe" prepare_asr.py
if not errorlevel 1 goto preview
goto unavailable
:projectPython
"..\.venv\Scripts\python.exe" prepare_asr.py
if not errorlevel 1 goto preview
goto unavailable
:python
python prepare_asr.py
if not errorlevel 1 goto preview
:unavailable
echo Voice setup failed. Check Python 3 and network access, then restart this launcher.
echo The dashboard and text input are still available.
:preview
echo Starting local dashboard at http://127.0.0.1:5189/assistant.html
call npm run dev:assistant
if not errorlevel 1 exit /b 0
:failed
pause
