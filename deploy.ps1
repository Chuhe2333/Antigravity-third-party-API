# Antigravity Third-Party API - One-Click Installer (Windows PowerShell)
# Supports both local execution (.\deploy.ps1 [args]) and remote one-liner:
#   irm https://raw.githubusercontent.com/Chuhe2333/Antigravity-third-party-API/main/deploy.ps1 | iex
# Close Antigravity first. No Git required: downloads repo ZIP directly when run remotely,
# auto-installs Node.js LTS, dependencies, and builds if needed.
$ErrorActionPreference = 'Stop'

$RepoUrl = 'https://github.com/Chuhe2333/Antigravity-third-party-API.git'
$RepoArchiveUrl = 'https://github.com/Chuhe2333/Antigravity-third-party-API/archive/refs/heads/main.zip'
$RepoBranch = 'main'
$DefaultInstallDir = Join-Path $env:USERPROFILE '.antigravity-third-party-api'

$EnsureNodeOnly = ($args.Count -gt 0 -and $args[0] -eq '-EnsureNodeOnly')
$ForwardArgs = if ($EnsureNodeOnly) { @() } else { @($args) }

function Refresh-SessionPath {
    $machinePath = [Environment]::GetEnvironmentVariable('Path', 'Machine')
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    $parts = @()
    if ($machinePath) { $parts += $machinePath }
    if ($userPath) { $parts += $userPath }
    $defaultNodeDir = 'C:\Program Files\nodejs'
    if (Test-Path -LiteralPath $defaultNodeDir) {
        $hasDir = ($parts -join ';').Split(';') | Where-Object { $_.TrimEnd('\') -ieq $defaultNodeDir }
        if (-not $hasDir) {
            $parts += $defaultNodeDir
        }
    }
    $env:Path = ($parts | Where-Object { $_ }) -join ';'
}

function Get-MinNodeVersion {
    param([string]$ProjectDir)
    $raw = ''
    if ($ProjectDir) {
        $pkgPath = Join-Path $ProjectDir 'package.json'
        if (Test-Path -LiteralPath $pkgPath) {
            try {
                $pkg = Get-Content -LiteralPath $pkgPath -Raw -Encoding UTF8 | ConvertFrom-Json
                if ($pkg.engines -and $pkg.engines.node) {
                    $raw = [string]$pkg.engines.node
                }
            } catch {
                $raw = ''
            }
        }
    }
    if ($raw -match '(\d+)\.(\d+)\.(\d+)') {
        return [version]"$($Matches[1]).$($Matches[2]).$($Matches[3])"
    }
    if ($raw -match '(\d+)\.(\d+)') {
        return [version]"$($Matches[1]).$($Matches[2]).0"
    }
    if ($raw -match '(\d+)') {
        return [version]"$($Matches[1]).0.0"
    }
    return [version]'20.0.0'
}

function Get-InstalledNodeVersion {
    $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
    if (-not $nodeCmd) { return $null }
    try {
        $verStr = (& $nodeCmd.Source -p 'process.versions.node' 2>$null | Select-Object -First 1)
        if ($verStr -and ($verStr.Trim() -match '^(\d+\.\d+\.\d+)')) {
            return [version]$Matches[1]
        }
    } catch {
        return $null
    }
    return $null
}

function Test-NodeEnvironment {
    param([version]$MinVersion)
    $nodeVer = Get-InstalledNodeVersion
    $npmCmd = Get-Command npm -ErrorAction SilentlyContinue
    if (-not $nodeVer -or -not $npmCmd) {
        return $false
    }
    return ($nodeVer -ge $MinVersion)
}

function Install-NodeFromOfficialMsi {
    param([version]$MinVersion)
    Write-Host '[INFO] Downloading latest Node.js LTS MSI from nodejs.org...'
    $indexUrl = 'https://nodejs.org/dist/index.json'
    try {
        $releases = Invoke-RestMethod -Uri $indexUrl -TimeoutSec 30
    } catch {
        Write-Warning "Failed to fetch Node.js release index: $($_.Exception.Message)"
        return $false
    }

    $target = $releases | Where-Object {
        $_.lts -ne $false -and $_.version -match '^v(\d+\.\d+\.\d+)$' -and ([version]$Matches[1] -ge $MinVersion)
    } | Select-Object -First 1

    if (-not $target) {
        Write-Warning "Could not find a Node.js LTS release matching >= $MinVersion."
        return $false
    }

    $ver = $target.version
    $arch = if (-not [Environment]::Is64BitOperatingSystem) {
        'x86'
    } elseif ($env:PROCESSOR_ARCHITECTURE -ieq 'ARM64') {
        'arm64'
    } else {
        'x64'
    }

    $msiName = "node-$ver-$arch.msi"
    $msiUrl = "https://nodejs.org/dist/$ver/$msiName"
    $msiPath = Join-Path $env:TEMP $msiName

    try {
        Write-Host "[INFO] Downloading $msiUrl ..."
        Invoke-WebRequest -Uri $msiUrl -OutFile $msiPath -UseBasicParsing -TimeoutSec 180
        Write-Host "[INFO] Installing $msiName silently (UAC prompt may appear)..."
        $proc = Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/i', "`"$msiPath`"", '/qn', '/norestart') -Wait -PassThru
        if ($proc.ExitCode -ne 0) {
            Write-Warning "Silent MSI installation exited with code $($proc.ExitCode). You may need administrator privileges or to install manually from https://nodejs.org/."
            return $false
        }
        return $true
    } catch {
        Write-Warning "Official MSI download/install failed: $($_.Exception.Message)"
        return $false
    } finally {
        if (Test-Path -LiteralPath $msiPath) {
            Remove-Item -LiteralPath $msiPath -Force -ErrorAction SilentlyContinue
        }
    }
}

function Ensure-NodeInstalled {
    param([string]$ProjectDir)
    $minVersion = Get-MinNodeVersion -ProjectDir $ProjectDir
    if (Test-NodeEnvironment -MinVersion $minVersion) {
        return
    }

    $currentVer = Get-InstalledNodeVersion
    if ($currentVer) {
        Write-Host "[INFO] Detected Node.js v$currentVer, but >= v$minVersion (with npm) is required. Attempting auto-upgrade to LTS..."
    } else {
        Write-Host "[INFO] Node.js / npm not found (required >= v$minVersion). Attempting automatic LTS installation..."
    }

    if (Get-Command winget -ErrorAction SilentlyContinue) {
        Write-Host '[INFO] Installing Node.js LTS via winget...'
        try {
            & winget install --id OpenJS.NodeJS.LTS -e --source winget --accept-source-agreements --accept-package-agreements
        } catch {
            Write-Warning "winget install failed: $($_.Exception.Message)"
        }
        Refresh-SessionPath
        if (Test-NodeEnvironment -MinVersion $minVersion) {
            Write-Host "[OK] Node.js v$(Get-InstalledNodeVersion) is ready."
            return
        }
    }

    if (Get-Command choco -ErrorAction SilentlyContinue) {
        Write-Host '[INFO] Falling back to Chocolatey (choco install nodejs-lts -y)...'
        try {
            & choco install nodejs-lts -y
        } catch {
            Write-Warning "choco install failed: $($_.Exception.Message)"
        }
        Refresh-SessionPath
        if (Test-NodeEnvironment -MinVersion $minVersion) {
            Write-Host "[OK] Node.js v$(Get-InstalledNodeVersion) is ready."
            return
        }
    }

    if (Get-Command scoop -ErrorAction SilentlyContinue) {
        Write-Host '[INFO] Falling back to Scoop (scoop install nodejs-lts)...'
        try {
            & scoop install nodejs-lts
        } catch {
            Write-Warning "scoop install failed: $($_.Exception.Message)"
        }
        Refresh-SessionPath
        if (Test-NodeEnvironment -MinVersion $minVersion) {
            Write-Host "[OK] Node.js v$(Get-InstalledNodeVersion) is ready."
            return
        }
    }

    $null = Install-NodeFromOfficialMsi -MinVersion $minVersion
    Refresh-SessionPath
    if (Test-NodeEnvironment -MinVersion $minVersion) {
        Write-Host "[OK] Node.js v$(Get-InstalledNodeVersion) is ready."
        return
    }

    throw "Failed to automatically install Node.js >= v$minVersion with npm. Please install Node.js LTS manually from https://nodejs.org/ and re-run."
}

function Download-And-ExtractRepo {
    param([string]$TargetDir)
    try {
        [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    } catch {}

    $stamp = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    $zipPath = Join-Path $env:TEMP "antigravity-api-$stamp.zip"
    $extractDir = Join-Path $env:TEMP "antigravity-api-extract-$stamp"

    try {
        Write-Host "[INFO] Downloading repository archive from $RepoArchiveUrl ..."
        Invoke-WebRequest -Uri $RepoArchiveUrl -OutFile $zipPath -UseBasicParsing -TimeoutSec 120

        Write-Host '[INFO] Extracting repository archive...'
        Expand-Archive -LiteralPath $zipPath -DestinationPath $extractDir -Force

        $innerDir = Get-ChildItem -LiteralPath $extractDir -Directory | Select-Object -First 1
        if (-not $innerDir) {
            throw 'Downloaded archive does not contain an expected root directory.'
        }

        if (-not (Test-Path -LiteralPath $TargetDir)) {
            New-Item -ItemType Directory -Path $TargetDir -Force | Out-Null
        }

        # Copy files over TargetDir while preserving existing local .env and node_modules
        Get-ChildItem -LiteralPath $innerDir.FullName -Force | ForEach-Object {
            if ($_.Name -in @('.env', 'node_modules')) {
                return
            }
            $dest = Join-Path $TargetDir $_.Name
            Copy-Item -LiteralPath $_.FullName -Destination $dest -Recurse -Force
        }
        Write-Host "[OK] Repository ready at $TargetDir"
    } finally {
        if (Test-Path -LiteralPath $zipPath) {
            Remove-Item -LiteralPath $zipPath -Force -ErrorAction SilentlyContinue
        }
        if (Test-Path -LiteralPath $extractDir) {
            Remove-Item -LiteralPath $extractDir -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}

function Resolve-ProjectDirectory {
    # 1. Running from local repo clone
    if (-not [string]::IsNullOrEmpty($PSScriptRoot) -and (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'scripts/deploy.mjs'))) {
        return $PSScriptRoot
    }
    # 2. Current working directory is already the repo
    $cwd = (Get-Location).Path
    if ((Test-Path -LiteralPath (Join-Path $cwd 'package.json')) -and (Test-Path -LiteralPath (Join-Path $cwd 'scripts/deploy.mjs'))) {
        return $cwd
    }
    # 3. Existing git checkout + git available -> fast-forward pull
    if ((Test-Path -LiteralPath (Join-Path $DefaultInstallDir '.git')) -and (Get-Command git -ErrorAction SilentlyContinue)) {
        Write-Host "[INFO] Updating existing git checkout at $DefaultInstallDir ..."
        & git -C $DefaultInstallDir pull --ff-only origin $RepoBranch
        if ($LASTEXITCODE -ne 0) {
            Write-Warning 'git pull --ff-only failed; continuing with existing local checkout.'
        }
        return $DefaultInstallDir
    }
    # 4. No Git required: download ZIP archive directly
    Download-And-ExtractRepo -TargetDir $DefaultInstallDir
    return $DefaultInstallDir
}

if ($EnsureNodeOnly) {
    $checkDir = if (-not [string]::IsNullOrEmpty($PSScriptRoot)) { $PSScriptRoot } else { (Get-Location).Path }
    Ensure-NodeInstalled -ProjectDir $checkDir
    exit 0
}

Write-Host '========================================================'
Write-Host '  Antigravity Third-Party API - One-Click Deploy'
Write-Host '========================================================'
Write-Host ''

$ProjectDir = Resolve-ProjectDirectory
Ensure-NodeInstalled -ProjectDir $ProjectDir

Push-Location $ProjectDir
try {
    $isHelpOrRestore = $false
    foreach ($a in $ForwardArgs) {
        if ($a -in @('--restore', '--help', '-h')) {
            $isHelpOrRestore = $true
        }
    }

    # Ensure npm dependencies exist
    if (-not (Test-Path -LiteralPath (Join-Path $ProjectDir 'node_modules\.bin\tsc.cmd')) -or
        -not (Test-Path -LiteralPath (Join-Path $ProjectDir 'node_modules\@electron\asar'))) {
        Write-Host '[INFO] Installing dependencies (npm ci --ignore-scripts)...'
        & npm ci --ignore-scripts
        if ($LASTEXITCODE -ne 0) {
            Write-Warning 'npm ci failed, retrying with npm install --ignore-scripts...'
            & npm install --ignore-scripts
            if ($LASTEXITCODE -ne 0) {
                throw 'Dependency installation failed. Please check network connectivity and Node.js version.'
            }
        }
    }

    # Ensure TypeScript build output exists (skip in restore/help mode)
    if (-not $isHelpOrRestore -and -not (Test-Path -LiteralPath (Join-Path $ProjectDir 'dist\desktop.js'))) {
        Write-Host '[INFO] Building TypeScript engine (npm run build)...'
        & npm run build
        if ($LASTEXITCODE -ne 0) {
            throw 'TypeScript build failed.'
        }
    }

    # Default to --patch-language-server when invoked with no arguments
    $deployArgs = if ($ForwardArgs.Count -gt 0) { $ForwardArgs } else { @('--patch-language-server') }

    Write-Host "[INFO] Running deploy script: node scripts/deploy.mjs $($deployArgs -join ' ')"
    & node (Join-Path $ProjectDir 'scripts/deploy.mjs') @deployArgs
    $exitCode = $LASTEXITCODE
    if ($exitCode -ne 0) {
        exit $exitCode
    }
} finally {
    Pop-Location
}
