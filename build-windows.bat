@echo off
setlocal
cd /d "%~dp0"

if not exist package.json goto missing_project
where node >nul 2>nul
if errorlevel 1 goto missing_node
where npm >nul 2>nul
if errorlevel 1 goto missing_npm

echo Checking and installing launcher dependencies...
call npm install --include=dev --no-audit --no-fund
if errorlevel 1 goto install_failed

if not exist "node_modules\.bin\electron-builder.cmd" goto builder_missing

echo Checking Electron runtime...
call npx --no-install electron --version
if errorlevel 1 goto electron_download_failed

echo.
echo [Optional] Configure automatic launcher updates.
echo Enter a PUBLIC GitHub repository as owner/repo, or an HTTPS folder URL.
echo Example: myname/sluindlc-launcher
echo Press ENTER to keep the current update-config.json setting.
set "SLUINDLC_UPDATE_SOURCE="
set /p SLUINDLC_UPDATE_SOURCE=Update source: 
if not "%SLUINDLC_UPDATE_SOURCE%"=="" (
  call node configure-updates.cjs "%SLUINDLC_UPDATE_SOURCE%"
  if errorlevel 1 goto update_config_failed
)

echo Building Windows installer...
call npm run dist:win
if errorlevel 1 goto build_failed

echo.
echo Build completed. Installer and desktop shortcut support are ready.
echo For GitHub publishing, authenticate GitHub CLI and run publish-release.bat.
echo Open release and run SluinDLC Launcher Setup.exe to install.
if exist "%CD%\release" start "" "%CD%\release"
pause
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
echo ERROR: npm could not install dependencies. Check your connection and try again.
goto stop

:builder_missing
echo ERROR: electron-builder was not installed. Check the npm output above.
goto stop

:electron_download_failed
echo ERROR: Electron runtime could not be downloaded. Check GitHub connectivity.
goto stop

:build_failed
echo ERROR: Windows installer build failed. Send a screenshot of this window.
goto stop

:update_config_failed
echo ERROR: The update source is invalid. Use GitHub owner/repo or an HTTPS URL.
goto stop

:stop
pause
exit /b 1
