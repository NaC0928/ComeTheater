@echo off
chcp 65001 >nul
set "EXE_PATH=%~dp0ComeTheater.exe"
if not exist "%EXE_PATH%" (
    echo ComeTheater.exe が見つかりません。先に npm run pack:win を実行してください。
    pause
    exit /b 1
)
start "" "%EXE_PATH%" %*
