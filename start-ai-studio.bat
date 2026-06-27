@echo off
REM ============================================================
REM  Arduino AI Studio - dev launcher
REM  Double-click this file (or run it from any terminal) to
REM  start the app. It fixes the things that break a plain
REM  "yarn start":
REM    1) uses the project-local Node directly from .node\current
REM    2) calls Yarn from the user npm install path explicitly
REM    3) rebuilds first when the generated app files are missing
REM    4) clears ELECTRON_RUN_AS_NODE so Electron opens a window
REM    5) normalizes the drive-letter casing (C: not c:) so the
REM       yarn-workspace junction does not load @theia/core
REM       twice and crash with "Could not unbind
REM       serviceIdentifier: ElectronMainApplication".
REM ============================================================
setlocal

REM Resolve the script folder to its canonical filesystem casing
REM (uppercase drive letter). cmd's %~dp0 / cd keep the casing you
REM typed, and a lowercase "c:" makes Node load @theia/core twice.
for /f "usebackq delims=" %%I in (`powershell -NoProfile -Command "(Resolve-Path -LiteralPath '%~dp0').Path"`) do set "ROOT=%%I"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"
cd /d "%ROOT%"
set "NODE_DIR=%ROOT%\.node\current"
set "NODE_EXE=%NODE_DIR%\node.exe"
set "YARN_JS=%APPDATA%\npm\node_modules\yarn\bin\yarn.js"
set "BUILD_STAMP=%ROOT%\electron-app\src-gen\frontend\index.html"

REM Make sure Electron opens a real window.
set "ELECTRON_RUN_AS_NODE="
set "NODE_ENV="

if not exist "%NODE_EXE%" (
  echo [ERROR] Node not found at "%NODE_EXE%".
  echo Run the repair again or unzip Node into .node\current.
  pause
  exit /b 1
)

if not exist "%YARN_JS%" (
  echo [ERROR] Yarn not found at "%YARN_JS%".
  echo Reinstall Yarn or restore the global npm tools path.
  pause
  exit /b 1
)

echo Using Node:
"%NODE_EXE%" -v
echo.
echo Checking build output...
if not exist "%BUILD_STAMP%" (
  echo Build output missing, running a fresh dev build...
  call "%NODE_EXE%" "%YARN_JS%" --ignore-engines build:dev
  if errorlevel 1 (
    echo.
    echo [ERROR] build:dev failed.
    pause
    exit /b 1
  )
)

echo Starting Arduino AI Studio from "%ROOT%" ...
call "%NODE_EXE%" "%YARN_JS%" --ignore-engines start
if errorlevel 1 (
  echo.
  echo Start failed, attempting one rebuild and retry...
  call "%NODE_EXE%" "%YARN_JS%" --ignore-engines build:dev
  if errorlevel 1 (
    echo.
    echo [ERROR] build:dev failed during retry.
    pause
    exit /b 1
  )
  call "%NODE_EXE%" "%YARN_JS%" --ignore-engines start
)

echo.
echo App exited. Press any key to close this window.
pause >nul
