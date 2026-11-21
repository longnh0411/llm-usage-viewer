# Restart app: build xong roi khoi dong lai tray (tray tu start server).
#
# Thu tu BAT BUOC: dung server cu TRUOC khi build - build khi server dang
# chay se vo .next (README "Luu y & bay").
#
#   .\scripts\restart.ps1            # build + restart
#   .\scripts\restart.ps1 -NoBuild   # chi restart (da build roi)

param([switch]$NoBuild, [switch]$NoTray)

$ErrorActionPreference = 'Stop'

$RepoDir = Split-Path -Parent $PSScriptRoot
$Port    = 3111

# Bun: uu tien PATH, fallback cac vi tri cai pho bien (tray co the chay
# truoc khi Bun duoc cai -> PATH cu).
function Resolve-Bun {
    $cmd = Get-Command bun -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $candidates = @(
        "$env:USERPROFILE\.bun\bin\bun.exe",
        "$env:LOCALAPPDATA\Microsoft\WinGet\Packages\Oven-sh.Bun_Microsoft.Winget.Source_8wekyb3d8bbwe\bun-windows-x64\bun.exe",
        "$env:LOCALAPPDATA\Programs\bun\bun.exe",
        "$env:ProgramFiles\bun\bun.exe"
    )
    foreach ($c in $candidates) { if (Test-Path $c) { return $c } }
    $found = Get-ChildItem "$env:LOCALAPPDATA\Microsoft\WinGet\Packages" -Filter 'bun.exe' -Recurse -ErrorAction SilentlyContinue |
             Select-Object -First 1
    if ($found) { return $found.FullName }
    return $null
}

$bun = Resolve-Bun
if (-not $bun) { throw "Khong tim thay bun. Cai Bun 1.4+ roi thu lai." }

# ---- 1. dung server + tray cu ----
Get-CimInstance Win32_Process | Where-Object {
    $_.CommandLine -match 'next start' -or $_.CommandLine -match 'tray-app\.ps1'
} | ForEach-Object {
    Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
}
Start-Sleep -Seconds 2

# ---- 2. build ----
if (-not $NoBuild) {
    Write-Host "==> build..." -ForegroundColor Cyan
    Push-Location $RepoDir
    try {
        & $bun run build
        if ($LASTEXITCODE -ne 0) { throw "build that bai (exit $LASTEXITCODE)" }
    } finally {
        Pop-Location
    }
}

# ---- 3. khoi dong lai tray (tray tu start server) ----
if (-not $NoTray) {
    Write-Host "==> khoi dong tray..." -ForegroundColor Cyan
    Start-Process -FilePath "wscript.exe" `
        -ArgumentList (Join-Path $RepoDir 'windows-tray\tray-app.vbs') `
        -WindowStyle Hidden
    Start-Sleep -Seconds 12
}

# ---- 4. kiem tra ----
$listening = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
if ($listening) {
    Write-Host "==> server dang chay o http://127.0.0.1:$Port" -ForegroundColor Green
} else {
    Write-Host "==> server KHONG len - xem windows-tray\server.log" -ForegroundColor Red
    exit 1
}
