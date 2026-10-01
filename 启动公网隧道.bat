@echo off
chcp 65001 >nul
title 公网隧道 - 数智党校后端
echo ============================================================
echo   公网隧道：把本机后端(8001)暴露到公网
echo   注意：本窗口需保持打开，关闭即断线
echo ============================================================
echo.

set "CF=%LOCALAPPDATA%\cloudflared\cloudflared.exe"
if not exist "%CF%" (
    echo [错误] 未找到 cloudflared，请先确认已下载到：
    echo        %CF%
    pause
    exit /b 1
)

echo [1/2] 检查后端是否在运行...
netstat -ano | findstr ":8001.*LISTENING" >nul
if errorlevel 1 (
    echo    后端未运行，正在启动...
    start "" "%~dp0启动后端-控制台.bat"
    timeout /t 12 /nobreak >nul
)
echo    后端就绪

echo.
echo [2/2] 启动隧道（下方出现的 https://xxx.trycloudflare.com 就是公网地址）
echo       把这个地址告诉部署脚本，或直接访问 前端地址 + /docs 测试
echo.
"%CF%" tunnel --url http://localhost:8001

pause
