@echo off
chcp 65001 >nul
cd /d "%~dp0"

if not exist node_modules\electron\dist\electron.exe (
  echo 第一次运行，正在准备环境，请稍等...
  set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
  call npm install --no-audit --no-fund
  if not exist node_modules\electron\dist\electron.exe (
    call node node_modules\electron\install.js
  )
)

start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0"
