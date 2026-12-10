@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0frontend"

if not exist "node_modules" (
    echo 正在安装依赖...
    call npm install || exit /b 1
)

set NEXT_PUBLIC_API_BASE=

echo 正在构建...
call npm run build || exit /b 1

echo.
echo 构建完成。产物在 frontend\out，现在可以运行 run.bat
