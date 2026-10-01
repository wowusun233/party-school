@echo off
title Party School Admin Frontend

cd /d "%~dp0admin-frontend"

echo ============================================
echo   Party School - Start Admin Frontend
echo ============================================
echo.

if not exist "node_modules" (
    echo Installing dependencies...
    call npm install
    if errorlevel 1 (
        echo [ERROR] npm install failed. Is Node.js installed?
        pause
        exit /b 1
    )
)

if not exist ".env" copy .env.example .env >nul 2>&1

echo Starting Vite dev server on http://localhost:5173
echo Make sure backend is running on http://localhost:8001
echo Press Ctrl+C to stop
echo ============================================
echo.

call npm run dev

pause
