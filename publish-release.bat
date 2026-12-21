@echo off
setlocal
cd /d "%~dp0"

if not exist package.json goto missing_project
where node >nul 2>nul
if errorlevel 1 goto missing_node
where gh >nul 2>nul
if errorlevel 1 goto missing_gh

for /f "delims=" %%T in ('gh auth token 2^>nul') do set "GH_TOKEN=%%T"
if "%GH_TOKEN%"=="" goto not_logged_in
set "GITHUB_TOKEN=%GH_TOKEN%"

node -e "const c=require('./update-config.json'); if(c.provider!=='github'||!c.owner||!c.repo){console.error('Configure update-config.json as GitHub owner/repo first.');process.exit(1)} console.log('Publishing to '+c.owner+'/'+c.repo)"
if errorlevel 1 goto source_missing

echo Building and publishing the Windows release to GitHub Releases...
call npm install --include=dev --no-audit --no-fund
if errorlevel 1 goto install_failed
call npm run publish:win
if errorlevel 1 goto publish_failed

echo.
echo Release published. Installed launchers configured for this public repository can now detect it.
pause
exit /b 0

:missing_project
echo ERROR: package.json was not found. Extract the full project first.
goto stop
:missing_node
echo ERROR: Install Node.js first.
goto stop
:missing_gh
echo ERROR: GitHub CLI is missing. Install it from https://cli.github.com/ and run gh auth login.
start "" "https://cli.github.com/"
goto stop
:not_logged_in
echo ERROR: GitHub CLI is not signed in. Run gh auth login, then retry.
goto stop
:source_missing
echo ERROR: Configure update-config.json with GitHub owner/repo. Run configure-updates.cjs owner/repo.
goto stop
:install_failed
echo ERROR: Could not install npm dependencies.
goto stop
:publish_failed
echo ERROR: Publishing failed. Check GitHub repository permissions and builder output.
goto stop
:stop
pause
exit /b 1
