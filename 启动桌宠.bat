@echo off
cd /d "%~dp0"

if not exist "node_modules\electron\dist\electron.exe" (
  echo First run: preparing environment, please wait...
  set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
  call npm install --no-audit --no-fund
  if not exist "node_modules\electron\dist\electron.exe" (
    call node node_modules\electron\install.js
  )
)

start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0."
