@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0"

set "PATCH_ARGS=%*"
if "%~1"=="" set "PATCH_ARGS=--patch-language-server"

set "IS_CHECK_OR_HELP=0"
set "IS_RESTORE=0"
echo %PATCH_ARGS% | findstr /I /C:"--check" /C:"--help" /C:" -h" >nul && set "IS_CHECK_OR_HELP=1"
if "%~1"=="-h" set "IS_CHECK_OR_HELP=1"
echo %PATCH_ARGS% | findstr /I /C:"--restore" >nul && set "IS_RESTORE=1"

echo ========================================================
echo   Antigravity Third-Party API - Model Engine Patcher
echo   Args: %PATCH_ARGS%
echo ========================================================
echo.

if not exist "node_modules\.bin\tsc.cmd" (
    echo [0/5] Dependencies not found. Running npm ci --ignore-scripts...
    call npm ci --ignore-scripts
    if errorlevel 1 (
        echo.
        echo [FAILED] npm ci failed. Please check Node.js ^(>=22.12.0^) and network connectivity.
        pause
        exit /b 1
    )
    echo.
)

if "%IS_RESTORE%"=="0" (
    echo [1/5] Building TypeScript engine ^(npm run build^)...
    call npm run build
    if errorlevel 1 (
        echo.
        echo [FAILED] TypeScript build failed. Antigravity was not touched.
        pause
        exit /b 1
    )
) else (
    echo [1/5] --restore detected, skipping TypeScript build.
)

if "%IS_CHECK_OR_HELP%"=="1" (
    echo [2/5] Running read-only preflight check / help...
    node "%~dp0scripts\deploy.mjs" %PATCH_ARGS%
    if errorlevel 1 (
        pause
        exit /b 1
    )
    pause
    exit /b 0
)

if "%IS_RESTORE%"=="0" (
    echo [2/5] Running read-only compatibility preflight...
    node "%~dp0scripts\deploy.mjs" --check %PATCH_ARGS%
    if errorlevel 1 (
        echo.
        echo [BLOCKED] Preflight check failed. Antigravity was not closed or modified.
        pause
        exit /b 1
    )
) else (
    echo [2/5] Skipping patch preflight in restore mode.
)

echo.
echo [3/5] Closing running Antigravity and language_server processes...
taskkill /F /IM Antigravity.exe /T >nul 2>&1
taskkill /F /IM language_server*.exe /T >nul 2>&1
timeout /t 2 /nobreak >nul

echo [4/5] Checking rollback guard and cleaning stale deploy.lock...
for /d %%D in ("%LOCALAPPDATA%\Programs\Antigravity\resources\.antigravity-patch-*") do (
    if exist "%%~fD\rollback-*" (
        echo.
        echo [BLOCKED] Unfinished rollback snapshot detected at:
        echo           %%~fD
        echo           Aborting to protect original vendor backup files.
        pause
        exit /b 1
    )
)
if exist "%LOCALAPPDATA%\Programs\Antigravity\resources\.antigravity-model-patch\deploy.lock" (
    del /f /q "%LOCALAPPDATA%\Programs\Antigravity\resources\.antigravity-model-patch\deploy.lock" >nul 2>&1
)
for /d %%D in ("%LOCALAPPDATA%\Programs\Antigravity\resources\.antigravity-patch-*") do (
    rmdir /s /q "%%~fD" >nul 2>&1
)

echo [5/5] Deploying Hermes model engine patch...
node "%~dp0scripts\deploy.mjs" %PATCH_ARGS%
if errorlevel 1 (
    echo.
    echo [FAILED] Deployment did not complete. Check the error output above.
    pause
    exit /b 1
)

if "%IS_RESTORE%"=="1" (
    echo.
    echo ========================================================
    echo   [DONE] Original Antigravity files restored.
    echo ========================================================
    pause
    exit /b 0
)

echo.
echo Relaunching Antigravity...
if exist "%LOCALAPPDATA%\Programs\Antigravity\Antigravity.exe" (
    explorer.exe "%LOCALAPPDATA%\Programs\Antigravity\Antigravity.exe"
) else (
    echo [INFO] Antigravity.exe not found at default path; please launch it manually.
)
echo ========================================================
echo   [DONE] Model engine patch applied successfully.
echo ========================================================
timeout /t 3
