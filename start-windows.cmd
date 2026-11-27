@echo off
setlocal
cd /d "%~dp0"
where npm.cmd >nul 2>&1
if errorlevel 1 (
    echo Install Node.js 22 or newer to run Orbis Shelf.
    pause
    exit /b 1
)
if not exist "node_modules\cheerio\package.json" (
    call npm.cmd ci
    if errorlevel 1 (
        pause
        exit /b 1
    )
)
call npm.cmd start -- --lan
if errorlevel 1 pause
