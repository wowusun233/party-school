@echo off
chcp 65001 >nul
title 更新公网地址 - 数智党校
echo ============================================================
echo   隧道地址变更后，用它重新指向前端
echo   （每次重启"启动公网演示"后都需要跑一次）
echo ============================================================
echo.
set /p TUNNEL=请粘贴新的隧道地址(形如 https://xxx.trycloudflare.com):
if "%TUNNEL%"=="" ( echo 未输入，退出 & pause & exit /b 1 )

echo.
echo 正在更新配置并部署...
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$t='%TUNNEL%'.TrimEnd('/'); $p='%~dp0admin-frontend\netlify.toml'; $c=@\"[build]`n  command = `\"vite build`\"`n  publish = `\"dist`\"`n`n[[redirects]]`n  from = `\"/api/*`\"`n  to = `\"$t/api/:splat`\"`n  status = 200`n  force = true`n`n[[redirects]]`n  from = `\"/*`\"`n  to = `\"/index.html`\"`n  status = 200`n\"; [System.IO.File]::WriteAllText($p, $c, (New-Object System.Text.UTF8Encoding($false))); Write-Host '配置已更新'; $env:Path += ';C:\Users\Lenovo\AppData\Roaming\npm'; $env:NETLIFY_AUTH_TOKEN='nfp_9NCYc97AjG53WBXRTtPsCuogAREtbTTG77da'; Set-Location '%~dp0admin-frontend'; netlify deploy --dir=dist --prod"

echo.
echo 完成。访问 https://smart-party-school.netlify.app 验证。
pause
