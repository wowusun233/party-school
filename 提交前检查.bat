@echo off
chcp 65001 >nul
title 提交前检查 - 数智党校
echo ============================================================
echo   提交前检查:确认"即将提交的内容"里没有密钥 / 运行产物
echo ============================================================
echo.
git rev-parse --is-inside-work-tree >nul 2>&1
if errorlevel 1 (
    echo [错误] 当前目录还不是 git 仓库。先执行: git init -b main
    pause
    exit /b 1
)

echo [1/3] 暂存区文件数
for /f %%n in ('git diff --cached --name-only ^| find /c /v ""') do echo        共 %%n 个文件

echo.
echo [2/3] 危险路径(应该什么都不打印)
echo        —— 命中 .env / node_modules / .venv / *.db / tts_cache / uploads / *.pem / secrets.json 等
git diff --cached --name-only | findstr /i ".env node_modules .venv .db .sqlite tts_cache uploads asr_debug __pycache__ pytest-cache-files .pem .key .pfx .p12 id_rsa .npmrc secrets.json credentials.json .netlify"

echo.
echo [3/3] 密钥特征扫描(应该什么都不打印)
echo        —— 命中 Netlify 令牌 / OpenAI 风格 key / 腾讯云 AKID / 私钥
git grep --cached -n -I -E "nfp_[A-Za-z0-9]{10,}|sk-[A-Za-z0-9]{16,}|AKID[A-Za-z0-9]{10,}|BEGIN [A-Z ]*PRIVATE KEY"

echo.
echo ------------------------------------------------------------
echo 上面两段都为空,才可以提交:
echo     git commit -m "你的说明"
echo 想再看一眼具体改了什么: git diff --cached
echo ------------------------------------------------------------
pause
