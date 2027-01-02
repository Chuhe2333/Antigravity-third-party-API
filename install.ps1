& {
    $ErrorActionPreference = 'Stop'

    # 1. Clear Electron / Antigravity variables that can hijack Node.js execution.
    $null = Remove-Item -Path 'Env:ELECTRON_RUN_AS_NODE' -ErrorAction SilentlyContinue
    $null = Remove-Item -Path 'Env:ELECTRON_NO_ASAR' -ErrorAction SilentlyContinue
    Get-ChildItem -Path Env: -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -like 'ANTIGRAVITY_*' } |
        ForEach-Object { $null = Remove-Item -Path ("Env:" + $_.Name) -ErrorAction SilentlyContinue }

    $repoUrl    = 'https://github.com/Chuhe2333/Antigravity-third-party-API.git'
    $zipUrl     = 'https://github.com/Chuhe2333/Antigravity-third-party-API/archive/refs/heads/main.zip'
    $installDir = Join-Path $env:USERPROFILE '.antigravity-third-party-api'
    $minNode    = [version]'22.12.0'

    function Get-NodeVersion {
        $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
        if (-not $nodeCmd) { return $null }
        try {
            $raw = (& $nodeCmd.Source -v 2>$null | Out-String).Trim()
            if ($raw -match '^v?(\d+\.\d+\.\d+)') {
                return [version]$Matches[1]
            }
        } catch {
            return $null
        }
        return $null
    }

    function Update-ProcessPath {
        $machinePath = [Environment]::GetEnvironmentVariable('Path', 'Machine')
        $userPath    = [Environment]::GetEnvironmentVariable('Path', 'User')
        $parts = @()
        if ($machinePath) { $parts += $machinePath }
        if ($userPath)    { $parts += $userPath }
        $defaultNode = 'C:\Program Files\nodejs'
        if (Test-Path -LiteralPath $defaultNode) { $parts += $defaultNode }
        if ($parts.Count -gt 0) {
            $env:Path = ($parts -join ';')
        }
    }

    function Invoke-Checked {
        param(
            [Parameter(Mandatory = $true)][string]$FilePath,
            [Parameter(Mandatory = $true)][string[]]$Arguments,
            [Parameter(Mandatory = $true)][string]$Label
        )
        & $FilePath @Arguments | Out-Host
        if ($LASTEXITCODE -ne 0) {
            throw "$Label failed with exit code $LASTEXITCODE."
        }
    }

    # 2. Verify Node.js >= 22.12.0 (install LTS via winget when missing/outdated).
    $nodeVer = Get-NodeVersion
    if (-not $nodeVer -or $nodeVer -lt $minNode) {
        $wingetCmd = Get-Command winget -ErrorAction SilentlyContinue
        if (-not $wingetCmd) {
            throw "Node.js >= $minNode is required (found: $(if ($nodeVer) { $nodeVer } else { 'none' })). Install OpenJS.NodeJS.LTS manually and re-run."
        }
        Write-Host "[*] Installing OpenJS.NodeJS.LTS via winget..."
        [string[]]$wingetArgs = @(
            'install', '--id', 'OpenJS.NodeJS.LTS', '-e',
            '--accept-package-agreements', '--accept-source-agreements'
        )
        Invoke-Checked -FilePath $wingetCmd.Source -Arguments $wingetArgs -Label 'winget install OpenJS.NodeJS.LTS'
        Update-ProcessPath
        $nodeVer = Get-NodeVersion
        if (-not $nodeVer -or $nodeVer -lt $minNode) {
            throw "Node.js >= $minNode is still not available after winget installation. Open a new PowerShell window and re-run."
        }
    }
    Write-Host "[OK] Node.js $nodeVer"

    # 3. Clone or update repository into ~/.antigravity-third-party-api.
    #    Never touches ~/.gemini/antigravity/hermes_models.yaml or .env.
    $gitCmd = Get-Command git -ErrorAction SilentlyContinue
    if ($gitCmd) {
        if (Test-Path -LiteralPath (Join-Path $installDir '.git')) {
            Write-Host "[*] Updating repository in $installDir..."
            [string[]]$fetchArgs    = @('-C', $installDir, 'fetch', 'origin', 'main')
            [string[]]$checkoutArgs = @('-C', $installDir, 'checkout', 'main')
            [string[]]$pullArgs     = @('-C', $installDir, 'pull', '--ff-only', 'origin', 'main')
            Invoke-Checked -FilePath $gitCmd.Source -Arguments $fetchArgs    -Label 'git fetch'
            Invoke-Checked -FilePath $gitCmd.Source -Arguments $checkoutArgs -Label 'git checkout main'
            Invoke-Checked -FilePath $gitCmd.Source -Arguments $pullArgs     -Label 'git pull'
        } else {
            if (Test-Path -LiteralPath $installDir) {
                Remove-Item -LiteralPath $installDir -Recurse -Force
            }
            Write-Host "[*] Cloning repository into $installDir..."
            [string[]]$cloneArgs = @('clone', '--depth', '1', '--branch', 'main', $repoUrl, $installDir)
            Invoke-Checked -FilePath $gitCmd.Source -Arguments $cloneArgs -Label 'git clone'
        }
    } else {
        Write-Host "[*] git not found; downloading main.zip..."
        $tmpRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("antigravity-api-" + [guid]::NewGuid().ToString('N'))
        $zipFile = Join-Path $tmpRoot 'main.zip'
        $extDir  = Join-Path $tmpRoot 'extract'
        try {
            $null = New-Item -ItemType Directory -Path $extDir -Force
            Invoke-WebRequest -Uri $zipUrl -OutFile $zipFile -UseBasicParsing | Out-Null
            Expand-Archive -LiteralPath $zipFile -DestinationPath $extDir -Force | Out-Null
            $extracted = Get-ChildItem -LiteralPath $extDir -Directory | Select-Object -First 1
            if (-not $extracted) {
                throw 'Downloaded archive did not contain an extracted repository directory.'
            }
            if (-not (Test-Path -LiteralPath $installDir)) {
                $null = New-Item -ItemType Directory -Path $installDir -Force
            }
            Get-ChildItem -LiteralPath $extracted.FullName -Force | ForEach-Object {
                Copy-Item -LiteralPath $_.FullName -Destination $installDir -Recurse -Force
            }
        } finally {
            if (Test-Path -LiteralPath $tmpRoot) {
                Remove-Item -LiteralPath $tmpRoot -Recurse -Force -ErrorAction SilentlyContinue
            }
        }
    }

    $nodeExe = (Get-Command node -ErrorAction Stop).Source
    $npmExe  = (Get-Command npm  -ErrorAction Stop).Source

    # 4. Install dependencies, build, preflight check, patch, and copy plugin.
    Push-Location -LiteralPath $installDir
    try {
        Write-Host "[*] Running npm ci --ignore-scripts..."
        [string[]]$npmCiArgs = @('ci', '--ignore-scripts')
        Invoke-Checked -FilePath $npmExe -Arguments $npmCiArgs -Label 'npm ci --ignore-scripts'

        Write-Host "[*] Running npm run build..."
        [string[]]$npmBuildArgs = @('run', 'build')
        Invoke-Checked -FilePath $npmExe -Arguments $npmBuildArgs -Label 'npm run build'

        Write-Host "[*] Running compatibility preflight check..."
        [string[]]$checkArgs = @('scripts/deploy.mjs', '--check', '--patch-language-server')
        Invoke-Checked -FilePath $nodeExe -Arguments $checkArgs -Label 'deploy.mjs --check'

        Write-Host "[*] Applying patch..."
        [string[]]$applyArgs = @('scripts/deploy.mjs', '--patch-language-server')
        Invoke-Checked -FilePath $nodeExe -Arguments $applyArgs -Label 'deploy.mjs --patch-language-server'

        if (Test-Path -LiteralPath (Join-Path $installDir 'scripts/install-plugin.mjs')) {
            Write-Host "[*] Installing native sidecar plugin (--copy)..."
            [string[]]$pluginArgs = @('scripts/install-plugin.mjs', '--copy')
            Invoke-Checked -FilePath $nodeExe -Arguments $pluginArgs -Label 'install-plugin.mjs --copy'
        }
    } finally {
        Pop-Location
    }

    Write-Host "[OK] Antigravity Third-Party API installed successfully in $installDir."
    Write-Host "[OK] Existing ~/.gemini/antigravity/hermes_models.yaml and .env were not modified."
    Write-Host "[*] Please restart Antigravity Desktop to apply the changes."
}
