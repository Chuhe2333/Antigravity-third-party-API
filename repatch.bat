@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0"

REM Ensure clean system Node.js environment (never inherit Electron sidecar flags)
set "ELECTRON_RUN_AS_NODE="
set "ELECTRON_NO_ASAR="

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

call :EnsureNode
if errorlevel 1 (
    pause
    exit /b 1
)

if not exist "node_modules\.bin\tsc.cmd" (
    echo [0/5] Dependencies not found. Running npm ci --ignore-scripts...
    call npm ci --ignore-scripts
    if errorlevel 1 (
        echo [WARN] npm ci failed, retrying with npm install --ignore-scripts...
        call npm install --ignore-scripts
        if errorlevel 1 (
            echo.
            echo [FAILED] Dependency installation failed. Please check Node.js ^(>=22.12.0^) and network connectivity.
            pause
            exit /b 1
        )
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
taskkill /IM Antigravity.exe >nul 2>&1
set /a _AG_WAIT=0
:WaitAntigravityClose
tasklist /FI "IMAGENAME eq Antigravity.exe" 2>nul | find /I "Antigravity.exe" >nul
if errorlevel 1 goto AntigravityClosed
if %_AG_WAIT% GEQ 5 goto ForceCloseAntigravity
set /a _AG_WAIT+=1
timeout /t 1 /nobreak >nul
goto WaitAntigravityClose
:ForceCloseAntigravity
echo [INFO] Antigravity did not exit gracefully within 5s; forcing close...
taskkill /F /IM Antigravity.exe /T >nul 2>&1
:AntigravityClosed
tasklist /FI "IMAGENAME eq language_server.exe" 2>nul | find /I "language_server.exe" >nul
if not errorlevel 1 (
    taskkill /F /IM language_server*.exe /T >nul 2>&1
)
timeout /t 1 /nobreak >nul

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
set "AG_SHORTCUT=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Antigravity.lnk"
if exist "%AG_SHORTCUT%" (
    explorer.exe "%AG_SHORTCUT%"
) else if exist "%LOCALAPPDATA%\Programs\Antigravity\Antigravity.exe" (
    start "" "%LOCALAPPDATA%\Programs\Antigravity\Antigravity.exe" --remote-debugging-port=0
) else (
    echo [INFO] Antigravity.exe not found at default path; please launch it manually.
)
echo ========================================================
echo   [DONE] Model engine patch applied successfully.
echo ========================================================
timeout /t 3
exit /b 0

:EnsureNode
where node >nul 2>&1 && where npm >nul 2>&1 && (
    node -e "const fs=require('fs');let m='20.0.0';try{const e=JSON.parse(fs.readFileSync('package.json','utf8')).engines?.node||'';const x=e.match(/(\d+)(?:\.(\d+))?(?:\.(\d+))?/);if(x)m=[x[1],x[2]||0,x[3]||0].join('.');}catch{}const c=process.versions.node.split('.').map(Number);const r=m.split('.').map(Number);const ok=c[0]>r[0]||(c[0]===r[0]&&(c[1]>r[1]||(c[1]===r[1]&&c[2]>=r[2])));process.exit(ok?0:1);" >nul 2>&1
    if not errorlevel 1 exit /b 0
)

echo [INFO] Node.js / npm missing or below required version. Invoking auto-installer...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0deploy.ps1" -EnsureNodeOnly
if errorlevel 1 (
    echo.
    echo [FAILED] Automatic Node.js installation failed. Please install Node.js LTS from https://nodejs.org/.
    exit /b 1
)

REM Refresh PATH in current cmd.exe session from Machine and User environment variables
set "SYS_PATH="
set "USR_PATH="
for /f "usebackq tokens=2*" %%A in (`reg query "HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment" /v Path 2^>nul`) do set "SYS_PATH=%%B"
for /f "usebackq tokens=2*" %%A in (`reg query "HKCU\Environment" /v Path 2^>nul`) do set "USR_PATH=%%B"
set "PATH=%SYS_PATH%;%USR_PATH%;%PATH%"
if exist "C:\Program Files\nodejs\node.exe" set "PATH=C:\Program Files\nodejs;%PATH%"
echo.
exit /b 0
