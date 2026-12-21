@echo off
setlocal
chcp 65001 >nul
title 更新公网地址 - 数智党校
cd /d "%~dp0admin-frontend" || exit /b 1
set "TUNNEL="
set /p TUNNEL=请粘贴新的隧道地址(形如 https://xxx.trycloudflare.com):
powershell -NoProfile -Command "$t=$env:TUNNEL.TrimEnd('/'); if ($t -notmatch '^https://[a-z0-9-]+\.trycloudflare\.com$') {exit 1}; $p=(Resolve-Path 'netlify.toml').Path; $c=[IO.File]::ReadAllText($p); $pattern='https://[a-z0-9-]+\.trycloudflare\.com'; if ($c -notmatch $pattern) {exit 1}; [IO.File]::WriteAllText($p, ($c -replace $pattern,$t), (New-Object System.Text.UTF8Encoding($false)))"
if errorlevel 1 goto failed
call npm run build
if errorlevel 1 goto failed
call netlify deploy --dir=dist --prod
if errorlevel 1 goto failed
call npm run verify:asr -- https://smart-party-school.netlify.app
if errorlevel 1 goto failed
echo 发布和线上语音文件校验完成。
pause
exit /b 0

:failed
echo 更新或校验失败，请查看上方错误。若已经发布，请检查线上资源。
pause
exit /b 1
