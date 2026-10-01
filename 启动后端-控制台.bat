@echo off
chcp 65001 >nul
title 数智党校后端 - 实时日志
cd /d "%~dp0backend"
"..\.venv\Scripts\python.exe" -m uvicorn app.main:app --host 0.0.0.0 --port 8001
pause
