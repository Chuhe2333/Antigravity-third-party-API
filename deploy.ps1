# Antigravity Third-Party API - One-Click Installer (Windows PowerShell)
# Supports both local execution (.\deploy.ps1 [args]) and remote one-liner:
#   irm https://raw.githubusercontent.com/Chuhe2333/Antigravity-third-party-API/main/deploy.ps1 | iex
# Close Antigravity first. Auto-installs Git (when cloning), Node.js LTS, dependencies, and builds if needed.
$ErrorActionPreference = 'Stop'

$RepoUrl = 'https://github.com/Chuhe2333/Antigravity-third-party-API.git'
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
    foreach ($dir in @('C:\Program Files\nodejs', 'C:\Program Files\Git\cmd')) {
        if (Test-Path -LiteralPath $dir) {
            $hasDir = ($parts -join ';').Split(';') | Where-Object { $_.TrimEnd('\') -ieq $dir }
            if (-not $hasDir) {
                $parts += $dir
            }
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

function Ensure-GitInstalled {
    if (Get-Command git -ErrorAction SilentlyContinue) {
        return
    }
    Write-Host '[INFO] Git not found. Attempting automatic installation...'
    if (Get-Command winget -ErrorAction SilentlyContinue) {
        try {
            & winget install --id Git.Git -e --source winget --accept-source-agreements --accept-package-agreements
        } catch {
            Write-Warning "winget Git install failed: $($_.Exception.Message)"
        }
        Refresh-SessionPath
        if (Get-Command git -ErrorAction SilentlyContinue) { return }
    }
    if (Get-Command choco -ErrorAction SilentlyContinue) {
        try {
            & choco install git -y
        } catch {
            Write-Warning "choco Git install failed: $($_.Exception.Message)"
        }
        Refresh-SessionPath
        if (Get-Command git -ErrorAction SilentlyContinue) { return }
    }
    if (Get-Command scoop -ErrorAction SilentlyContinue) {
        try {
            & scoop install git
        } catch {
            Write-Warning "scoop Git install failed: $($_.Exception.Message)"
        }
        Refresh-SessionPath
        if (Get-Command git -ErrorAction SilentlyContinue) { return }
    }
    throw 'Git is required to clone the repository, and automatic installation failed. Please install Git from https://git-scm.com/ and re-run.'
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
    # 3. Remote one-liner execution: clone or update repository
    Ensure-GitInstalled
    if (Test-Path -LiteralPath (Join-Path $DefaultInstallDir '.git')) {
        Write-Host "[INFO] Updating existing repository at $DefaultInstallDir ..."
        & git -C $DefaultInstallDir pull --ff-only origin $RepoBranch
        if ($LASTEXITCODE -ne 0) {
            Write-Warning 'git pull --ff-only failed; continuing with existing local checkout.'
        }
    } else {
        Write-Host "[INFO] Cloning $RepoUrl into $DefaultInstallDir ..."
        & git clone --depth 1 --branch $RepoBranch $RepoUrl $DefaultInstallDir
        if ($LASTEXITCODE -ne 0) {
            throw "Failed to clone repository from $RepoUrl."
        }
    }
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
