@echo off
setlocal
cd /d "%~dp0"

if not exist package.json goto missing_project
where node >nul 2>nul
if errorlevel 1 goto missing_node
where npm >nul 2>nul
if errorlevel 1 goto missing_npm

echo.
echo [1/3] Checking and installing launcher dependencies...
echo Node version:
node --version
call npm install --include=dev --no-audit --no-fund
if errorlevel 1 goto install_failed

if not exist "node_modules\.bin\electron.cmd" goto electron_missing

echo.
echo [2/3] Preparing Electron desktop runtime...
echo The first start may download the Electron runtime. Keep this window open.
call npx --no-install electron --version
if errorlevel 1 goto electron_download_failed

echo.
echo [3/3] Starting SluinDLC Launcher...
call npm start
if errorlevel 1 goto launch_failed
exit /b 0

:missing_project
echo ERROR: package.json was not found. Extract the complete ZIP first.
goto stop

:missing_node
echo ERROR: Node.js is not installed or is missing from PATH.
echo Install Node.js 22 LTS or newer from https://nodejs.org/ and restart Windows.
start "" "https://nodejs.org/"
goto stop

:missing_npm
echo ERROR: npm was not found. Reinstall Node.js with npm enabled.
goto stop

:install_failed
echo ERROR: npm could not install dependencies.
echo Check your internet connection, then run this file again.
goto stop

:electron_missing
echo ERROR: Electron package was not installed. Check package.json and npm output above.
goto stop

:electron_download_failed
echo ERROR: Electron desktop runtime could not be downloaded or started.
echo Electron downloads its Windows runtime during its first run.
echo Check connection to GitHub and try again, or send a screenshot of this window.
goto stop

:launch_failed
echo ERROR: The launcher did not start. Send a screenshot of the last lines above.
goto stop

:stop
pause
exit /b 1
