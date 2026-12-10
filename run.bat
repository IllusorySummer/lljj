@echo off
chcp 65001 >nul
set PYTHONUTF8=1
set PYTHONIOENCODING=utf-8

set SONGLIST_DEV_CORS_ORIGINS=

setlocal
cd /d "%~dp0backend"

if not exist ".venv\Scripts\python.exe" (
    echo [错误] 找不到虚拟环境，请先执行：
    echo     cd backend
    echo     uv venv ^&^& uv pip install -e ".[dev]"
    exit /b 1
)

if not exist "..\frontend\out\index.html" (
    echo [警告] 没有找到前端产物 frontend\out
    echo         只会提供 API，网页打不开。请先执行 build.bat
    echo.
)

echo 正在启动：http://127.0.0.1:8000
echo 按 Ctrl+C 停止
echo.

".venv\Scripts\python.exe" -m uvicorn app.main:app --host 127.0.0.1 --port 8000
