@echo off
rem --- UTF-8 console: this file contains Chinese text (LAN banner below).
rem --- Same trick as 启动公网演示.bat; without it a GBK console prints mojibake.
chcp 65001 >nul
setlocal EnableExtensions
title Party School Backend

rem ===========================================================================
rem  Party School - Start Backend
rem
rem  This script does NOT assume where Python is installed.
rem
rem  Step 1: it searches THIS computer for a working python.exe.
rem  Step 2: it checks whether the .venv folder really belongs to this
rem          computer. A .venv copied from another PC can never work, because
rem          it remembers the other PC's Python path - that is the exact cause
rem          of the "did not find executable at C:\Users\<someone else>\..."
rem          error. Such a .venv is deleted and rebuilt here.
rem  Step 3: it installs the dependencies, skipping any single package that
rem          cannot be built on this Python version instead of dying.
rem
rem  The whole project folder can therefore be zipped and sent to anyone.
rem ===========================================================================

rem --- OPTIONAL: force one exact Python. Uncomment and edit the line below. ---
rem set "FORCE_PYTHON=D:\Python314\python.exe"

set "ROOT=%~dp0"
set "BACKEND=%ROOT%backend"
set "VENV=%ROOT%.venv"
set "VENV_PY=%VENV%\Scripts\python.exe"

echo ============================================
echo   Party School - Start Backend
echo ============================================
echo.

rem --- LAN / real-device debug info, runnable on its own:
rem       start_backend.bat --lan-info
rem     (also printed automatically on every normal start, see step 6)
if /i "%~1"=="--lan-info" (
    call :show_lan_info
    echo.
    pause
    exit /b 0
)

if not exist "%BACKEND%\app" (
    echo [ERROR] Cannot find the backend folder here:
    echo         %BACKEND%
    echo         Keep start_backend.bat inside the project root folder.
    pause
    exit /b 1
)

cd /d "%BACKEND%"

rem ---------- 1. find a usable Python ----------
set "PYTHON_EXE="
call :find_python

if not defined PYTHON_EXE (
    echo [ERROR] No usable Python was found on this computer.
    echo.
    echo   Please install Python 3.12 or 3.11 from:
    echo       https://www.python.org/downloads/
    echo   During setup, TICK the box "Add python.exe to PATH".
    echo   Then run this file again.
    echo.
    echo   Python already installed in an unusual folder? Open this .bat
    echo   with Notepad, uncomment the FORCE_PYTHON line at the top and
    echo   write your own python.exe path there.
    echo.
    pause
    exit /b 1
)

echo [INFO] Using Python: %PYTHON_EXE%
if defined PY_VERSION echo [INFO] Python version: %PY_VERSION%
echo.

if defined DRY_RUN (
    echo [INFO] DRY_RUN is set - Python detection finished, nothing was started.
    pause
    exit /b 0
)

rem ---------- 2. make sure .venv works on THIS computer ----------
set "NEED_VENV=0"
if not exist "%VENV_PY%" set "NEED_VENV=1"
if "%NEED_VENV%"=="0" (
    "%VENV_PY%" -c "import sys" >nul 2>&1
    if errorlevel 1 set "NEED_VENV=1"
)
rem --- a venv that was interrupted halfway can have python.exe but no pip ---
if "%NEED_VENV%"=="0" (
    "%VENV_PY%" -m pip --version >nul 2>&1
    if errorlevel 1 set "NEED_VENV=1"
)

if "%NEED_VENV%"=="1" (
    if exist "%VENV%" (
        echo [INFO] The .venv folder was built on a different computer and
        echo [INFO] cannot run here. Deleting it and building a fresh one ...
        rmdir /s /q "%VENV%" 2>nul
        if exist "%VENV%" (
            echo [ERROR] Could not delete "%VENV%".
            echo         Stop any running backend / close editors using it,
            echo         then run this file again.
            pause
            exit /b 1
        )
    ) else (
        echo [INFO] No virtualenv yet - creating one at .venv ...
    )

    echo [INFO] Creating the virtualenv now, this may take a moment ...
    "%PYTHON_EXE%" -m venv "%VENV%"
    if errorlevel 1 (
        echo [ERROR] Failed to create the virtualenv with:
        echo         %PYTHON_EXE%
        pause
        exit /b 1
    )
)

rem ---------- 3. make sure dependencies are installed ----------
"%VENV_PY%" -c "import uvicorn, fastapi, sqlalchemy, pydantic, aiosqlite, PIL, reportlab" >nul 2>&1
if errorlevel 1 (
    set "NEED_PIP=1"
    echo [INFO] Installing dependencies from requirements.txt ...
    "%VENV_PY%" -m pip install --upgrade pip >nul 2>&1

    "%VENV_PY%" -m pip install -r requirements.txt
    if errorlevel 1 (
        echo.
        echo [WARN] Some packages have no ready-made build for this Python.
        echo [WARN] Retrying with a China mirror and without hard failures ...
        "%VENV_PY%" -m pip install -r requirements.txt -i https://pypi.tuna.tsinghua.edu.cn/simple
    )

    rem --- Tsinghua down (happened 2026-09-20)? fall back to Aliyun before giving up ---
    "%VENV_PY%" -c "import uvicorn, fastapi, sqlalchemy, pydantic, aiosqlite, PIL, reportlab" >nul 2>&1
    if errorlevel 1 (
        echo.
        echo [WARN] Tsinghua mirror unavailable - trying Aliyun mirror ...
        "%VENV_PY%" -m pip install -r requirements.txt -i https://mirrors.aliyun.com/pypi/simple
    )

    rem --- still broken? install line by line and skip what cannot be built ---
    "%VENV_PY%" -c "import uvicorn, fastapi, sqlalchemy, pydantic, aiosqlite, PIL, reportlab" >nul 2>&1
    if errorlevel 1 (
        echo.
        echo [INFO] Installing package by package, skipping incompatible ones ...
        for /f "usebackq eol=# tokens=*" %%r in ("requirements.txt") do (
            if not "%%r"=="" (
                "%VENV_PY%" -m pip install "%%r" -q
                if errorlevel 1 (
                    echo [WARN] skipped: %%r
                    set "SKIPPED_PKG=1"
                )
            )
        )
        if defined SKIPPED_PKG (
            echo.
            echo [WARN] Some packages were skipped. If the backend still starts,
            echo [WARN] you do not need them. If it fails on an import, install
            echo [WARN] Python 3.12 or 3.11 and run this file again.
        )
    )

    rem --- refuse to continue only when the backend really cannot run ---
    "%VENV_PY%" -c "import uvicorn, fastapi, sqlalchemy, pydantic, aiosqlite, PIL, reportlab" >nul 2>&1
    if errorlevel 1 (
        echo.
        echo [ERROR] The core packages could not be installed.
        echo.
        echo   Most common reason: this Python version is too new for the
        echo   versions pinned in requirements.txt. Install Python 3.12 or
        echo   3.11 from https://www.python.org/downloads/ and run again,
        echo   or set FORCE_PYTHON at the top of this file to an older one.
        echo.
        pause
        exit /b 1
    )
    echo [INFO] Dependencies ready.
)
echo.

rem ---------- 4. project config ----------
if not exist ".env" copy .env.example .env >nul 2>&1

rem ---------- 5. free port 8001 if something is still holding it ----------
echo [INFO] Checking port 8001 ...
"%VENV_PY%" -c "import socket;s=socket.socket();s.settimeout(1);s.bind(('',8001));s.close()" 2>nul
if errorlevel 1 (
    echo [INFO] Port 8001 is in use - trying to free it ...
    for /f "tokens=5" %%a in ('netstat -ano ^| findstr :8001') do taskkill /F /PID %%a 2>nul
    timeout /t 2 /nobreak >nul
)

rem ---------- 6. LAN / real-device debug info ----------
rem 真机调试必看:手机访问不到 localhost,必须用下面这个局域网地址。
rem 顺便自动核对 miniprogram/config/index.js 有没有跟着改(改错地址 = 一直"网络错误")
call :show_lan_info

echo.
echo Starting uvicorn on http://localhost:8001
if defined LANIP echo           and on LAN:  http://%LANIP%:8001
echo API docs: http://localhost:8001/docs
if defined LANIP echo Phone self-test: http://%LANIP%:8001/docs
echo Press Ctrl+C to stop
echo ============================================
echo.

"%VENV_PY%" -m uvicorn app.main:app --host 0.0.0.0 --port 8001 --reload

pause
exit /b 0

rem ===========================================================================
rem  Helpers
rem ===========================================================================

rem --- LAN / real-device debug banner -------------------------------------
rem  Why this exists: 手机上的 localhost 是手机自己,真机调试必须用电脑的局域网 IP。
rem  改错/忘了改 config/index.js 的表现就是一直弹「网络错误」,而肉眼看不出原因,
rem  所以这里把它一次性摊开:本机 IP、手机自检 URL、config 是否已跟上、防火墙放行命令。
:show_lan_info
echo ------------------------------------------------
echo   Phone / real-device debug (LAN) checklist
echo ------------------------------------------------
set "LANIP="
call :first_lan_ip LANIP
if not defined LANIP (
    echo   [!] No LAN IPv4 found - is Wi-Fi / network cable connected?
    echo.
    exit /b 1
)
echo   This PC (LAN IP):  %LANIP%
echo   Phone self-test:   http://%LANIP%:8001/docs
echo       open that in the PHONE BROWSER (not WeChat):
echo       page loads  = LAN + firewall are fine
echo       cannot load = firewall / router AP isolation, not a mini-program bug
echo.
rem --- is miniprogram/config/index.js pointing at THIS ip? ---
findstr /c:"%LANIP%" "%ROOT%miniprogram\config\index.js" >nul 2>&1
if errorlevel 1 (
    echo   [!] miniprogram\config\index.js does NOT contain %LANIP%
    echo       edit it to:   const API_BASE = 'http://%LANIP%:8001/api/v1'
    echo       ^(a stale IP there is THE most common cause of "网络错误" on a phone^)
) else (
    echo   [OK] miniprogram\config\index.js already points at %LANIP%
)
echo.
rem --- inbound rule for 8001 (reading it needs admin, so treat failure as "unknown") ---
netsh advfirewall firewall show rule name="PartySchoolBackend8001" >nul 2>&1
if errorlevel 1 (
    echo   [?] Inbound rule for port 8001 not found ^(or not readable without admin^).
    echo       Run this ONCE in an ADMIN PowerShell if the phone cannot load /docs:
    echo.
    echo       New-NetFirewallRule -DisplayName "PartySchoolBackend8001" -Direction Inbound -Protocol TCP -LocalPort 8001 -Action Allow -Profile Any
    echo.
) else (
    echo   [OK] Inbound firewall rule "PartySchoolBackend8001" exists.
)
echo   Also check:
echo     1) DevTools - Details - Local Settings - tick "do not verify legal domain..."
echo     2) phone and PC on the SAME Wi-Fi, router "AP isolation" OFF
echo     3) iPhone: Settings - WeChat - "Local Network" permission ON
echo     4) quit 360 / Huorong / Tencent PC Manager while testing (they block LAN)
echo     5) newest IP:  ipconfig ^| findstr /i "IPv4"
echo ------------------------------------------------
echo.
exit /b 0

rem --- first LAN IPv4 of this PC. %1 = variable name to receive it.
rem --- prefer 192.168.x, then 10.x, then anything (never 127.x: loopback is useless
rem --- for a phone). No delayed expansion on purpose - the rest of this script
rem --- does not enable it, and enabling it would break paths containing "!".
:first_lan_ip
set "IP_TMP="
for /f "tokens=2 delims=:" %%a in ('ipconfig ^| findstr /r /c:"IPv4.*192\.168\."') do if not defined IP_TMP set "IP_TMP=%%a"
if not defined IP_TMP for /f "tokens=2 delims=:" %%a in ('ipconfig ^| findstr /r /c:"IPv4.*10\."') do if not defined IP_TMP set "IP_TMP=%%a"
if not defined IP_TMP for /f "tokens=2 delims=:" %%a in ('ipconfig ^| findstr /r /c:"IPv4"') do if not defined IP_TMP set "IP_TMP=%%a"
if not defined IP_TMP exit /b 1
call set "IP_TMP=%%IP_TMP: =%%"
call set "%~1=%%IP_TMP%%"
set "IP_TMP="
exit /b 0

rem --- probe one candidate: it must exist, must not be the Microsoft Store
rem --- stub, and must be Python 3.10 or newer.
:probe_py
if "%~1"=="" exit /b 1
if defined PYTHON_EXE exit /b 0
set "CAND=%~1"
set "CAND_NOTSTORE=%CAND:WindowsApps=%"
if not "%CAND_NOTSTORE%"=="%CAND%" exit /b 1
if not exist "%CAND%" exit /b 1
"%CAND%" -c "import sys;raise SystemExit(0 if sys.version_info[:2]>=(3,10) else 3)" >nul 2>&1
if errorlevel 1 exit /b 1
set "PYTHON_EXE=%CAND%"

rem --- remember the exact version (a temp file avoids nested-quote problems
rem --- with python.exe paths that contain spaces)
set "PY_VERSION="
"%CAND%" -c "import sys;print(sys.version.split()[0])" > "%TEMP%\_ps_pyver.tmp" 2>nul
if exist "%TEMP%\_ps_pyver.tmp" (
    set /p PY_VERSION=<"%TEMP%\_ps_pyver.tmp"
    del "%TEMP%\_ps_pyver.tmp" >nul 2>&1
)
exit /b 0

rem --- search the machine for a working python.exe, best candidate first.
rem --- 3.11 / 3.12 are tried first on purpose: the pinned packages in
rem --- requirements.txt have ready-made builds for them, while very new
rem --- versions such as 3.14 often have to compile from source and fail.
:find_python
rem 1) manual override
if defined FORCE_PYTHON call :probe_py "%FORCE_PYTHON%"
if defined PYTHON_EXE exit /b 0

rem 2) the "py" launcher shipped by python.org installers
for %%v in (3.12 3.11 3.13 3.10) do (
    if not defined PYTHON_EXE (
        for /f "delims=" %%i in ('py -%%v -c "import sys;print(sys.executable)" 2^>nul') do call :probe_py "%%i"
    )
)
if defined PYTHON_EXE exit /b 0

rem 3) newest 3.x the launcher knows about
for /f "delims=" %%i in ('py -3 -c "import sys;print(sys.executable)" 2^>nul') do (
    if not defined PYTHON_EXE call :probe_py "%%i"
)
if defined PYTHON_EXE exit /b 0

rem 4) python / python3 on PATH
for %%c in (python.exe python3.exe) do (
    for /f "delims=" %%i in ('where %%c 2^>nul') do (
        if not defined PYTHON_EXE call :probe_py "%%i"
    )
)
if defined PYTHON_EXE exit /b 0

rem 5) Python registered in the Windows registry
for %%h in (
    "HKLM\SOFTWARE\Python\PythonCore"
    "HKCU\SOFTWARE\Python\PythonCore"
    "HKLM\SOFTWARE\WOW6432Node\Python\PythonCore"
) do (
    for /f "tokens=2,*" %%a in ('reg query %%h /s /v ExecutablePath 2^>nul ^| findstr /i "REG_SZ"') do (
        if not defined PYTHON_EXE call :probe_py "%%b"
    )
)
if defined PYTHON_EXE exit /b 0

rem 6) usual install folders, e.g. D:\Python312, %LocalAppData%\Programs\Python\...
for %%r in (
    "%LocalAppData%\Programs\Python"
    "%ProgramFiles%"
    "%ProgramFiles(x86)%"
    "C:"
    "D:"
    "E:"
    "F:"
    "G:"
    "H:"
) do (
    for /d %%d in ("%%~r\Python3*") do (
        if not defined PYTHON_EXE call :probe_py "%%~fd\python.exe"
    )
)
if defined PYTHON_EXE exit /b 0

rem 7) Anaconda / Miniconda
for %%p in (
    "%UserProfile%\anaconda3\python.exe"
    "%UserProfile%\miniconda3\python.exe"
    "%ProgramData%\anaconda3\python.exe"
    "%ProgramData%\miniconda3\python.exe"
    "C:\anaconda3\python.exe"
    "D:\anaconda3\python.exe"
    "D:\anaconda\python.exe"
) do (
    if not defined PYTHON_EXE call :probe_py "%%~p"
)

exit /b 0
