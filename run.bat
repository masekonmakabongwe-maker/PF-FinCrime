@echo off
rem Sets up and starts Card Fraud Dispute Management on this PC.
rem Double-click to run. Close this window (or press Ctrl+C) to stop the app.
setlocal
cd /d "%~dp0"
title Card Fraud Dispute Management

rem ---- find Python and Node ----
set "PY="
py -3 --version >nul 2>nul && set "PY=py -3"
if not defined PY python --version >nul 2>nul && set "PY=python"
if not defined PY (
    echo [X] Python was not found. Install Python 3.10 or newer from https://www.python.org/downloads/
    echo     and tick "Add python.exe to PATH" in the installer. Then run this file again.
    goto :fail
)
node --version >nul 2>nul
if errorlevel 1 (
    echo [X] Node.js was not found. Install the LTS version from https://nodejs.org/ then run this file again.
    goto :fail
)

echo [1/4] Preparing the Python environment...
if not exist "backend\.venv\Scripts\python.exe" (
    %PY% -m venv "backend\.venv"
    if errorlevel 1 goto :fail
)
"backend\.venv\Scripts\python.exe" -m pip install -q --disable-pip-version-check -r "backend\requirements.txt"
if errorlevel 1 goto :fail

echo [2/4] Checking settings...
if not exist "backend\.env" (
    copy "backend\.env.example" "backend\.env" >nul
    echo       Created backend\.env - add your Purple Fabric credentials there to run the live cases.
)

echo [3/4] Building the UI...
pushd frontend
if not exist "node_modules" (
    call npm install --no-audit --no-fund
    if errorlevel 1 ( popd & goto :fail )
)
call npm run build
if errorlevel 1 ( popd & goto :fail )
popd

rem ---- CDD workbench: its own app on http://localhost:3002, opened from the product (needs Node.js 22+) ----
echo       Starting the CDD workbench at http://localhost:3002 (first run installs and builds it)...
start "PF FinCrime - CDD workbench" /min cmd /c ""backend\.venv\Scripts\python.exe" "backend\scripts\run_cdd.py""

echo [4/4] Starting the app at http://localhost:8000
echo       http://localhost:8000 is the landing page; "Sign in" there opens the product.
echo       Leave this window open while you test. Close it to stop the app.
echo       The CDD workbench runs in its own minimised window; close that window to stop it.
start "" /b cmd /c "ping -n 5 127.0.0.1 >nul & start http://localhost:8000"
cd backend
".venv\Scripts\python.exe" -m uvicorn app.main:app --port 8000
goto :end

:fail
echo.
echo Setup did not finish. The message above says what went wrong.

:end
echo.
pause
