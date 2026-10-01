@echo off
chcp 65001 >nul
title 公网演示一键启动 - 数智党校
echo ============================================================
echo   数智党校学习系统 - 公网演示启动
echo ------------------------------------------------------------
echo   启动内容：后端服务(8001) + 公网隧道
echo   演示期间本窗口不要关闭，关闭即断线
echo ============================================================
echo.

set "ROOT=%~dp0"
set "CF=%LOCALAPPDATA%\cloudflared\cloudflared.exe"

echo [1/3] 启动后端...
start "" "%ROOT%启动后端-控制台.bat"
echo     等待后端就绪...
timeout /t 15 /nobreak >nul
curl -s -o nul -w "     后端状态: HTTP %%{http_code}\n" http://127.0.0.1:8001/docs

echo.
echo [2/3] 启动公网隧道...
if not exist "%CF%" (
    echo     [错误] 未找到 cloudflared: %CF%
    pause
    exit /b 1
)
echo     （下方会显示 https://xxx.trycloudflare.com 地址）
echo.

echo [3/3] 保持本窗口开启，访问前端地址即可演示：
echo     前端: https://smart-party-school.netlify.app
echo.
echo ------------------------------------------------------------
echo   注意：隧道地址每次启动都会变。
echo   若前端提示网络错误，请运行"更新公网地址.bat"重新指向。
echo ------------------------------------------------------------
echo.

"%CF%" tunnel --url http://127.0.0.1:8001

pause
