@echo off
chcp 65001 >nul
title 更新公网地址 - 数智党校
echo ============================================================
echo   隧道地址变更后，用它重新指向前端并部署
echo   （每次重启"启动公网演示"后都需要跑一次）
echo ============================================================
echo.
echo   前置条件：
echo     1) 本机已装 netlify-cli 并登录：npm i -g netlify-cli  ^&  netlify login
echo     2) 公网隧道已在运行（启动公网演示.bat / 启动公网隧道.bat）
echo.
echo   ⚠️ 本脚本**不从文件里读令牌**：令牌只来自 netlify login 的本地登录态
echo      或环境变量 NETLIFY_AUTH_TOKEN。不要把令牌写进任何被提交的文件里 ——
echo      这个仓库要推到 GitHub，写进去等于把站点交出去。
echo.
set /p TUNNEL=请粘贴新的隧道地址(形如 https://xxx.trycloudflare.com):
if "%TUNNEL%"=="" ( echo 未输入，退出 & pause & exit /b 1 )

where netlify >nul 2>&1
if errorlevel 1 (
    echo.
    echo [错误] PATH 里找不到 netlify CLI。先执行：
    echo         npm i -g netlify-cli
    echo         netlify login
    pause
    exit /b 1
)

echo.
echo [1/3] 更新 admin-frontend\netlify.toml 的 API 反代地址...
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$t='%TUNNEL%'.TrimEnd('/'); $p='%~dp0admin-frontend\netlify.toml'; $c=@\"[build]`n  command = `\"vite build`\"`n  publish = `\"dist`\"`n`n[[redirects]]`n  from = `\"/api/*`\"`n  to = `\"$t/api/:splat`\"`n  status = 200`n  force = true`n`n[[redirects]]`n  from = `\"/*`\"`n  to = `\"/index.html`\"`n  status = 200`n\"; [System.IO.File]::WriteAllText($p, $c, (New-Object System.Text.UTF8Encoding($false))); Write-Host '     netlify.toml 已更新'"
if errorlevel 1 ( echo [错误] 写 netlify.toml 失败 & pause & exit /b 1 )

pushd "%~dp0admin-frontend"
echo.
echo [2/3] 构建前端(必须先构建再部署,否则线上还是旧界面)...
call npm run build
if errorlevel 1 ( echo [错误] 构建失败,已中止 & popd & pause & exit /b 1 )

echo.
echo [3/3] 部署到 Netlify...
call netlify deploy --dir=dist --prod
if errorlevel 1 ( echo [错误] 部署失败 & popd & pause & exit /b 1 )
popd

echo.
echo 完成。访问 https://smart-party-school.netlify.app 验证。
pause
