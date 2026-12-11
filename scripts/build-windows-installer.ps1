# Build installer Windows (.exe) bằng Inno Setup — tương đương gói .deb bên Linux.
#
#   .\scripts\build-windows-installer.ps1
#   .\scripts\build-windows-installer.ps1 -BinPath <exe>
#
# Yêu cầu: Inno Setup 6 (ISCC.exe) — cài bằng `winget install JRSoftware.InnoSetup`.
# Kết quả: .\dist\llm-usage-view_<version>_x64_setup.exe

param(
    [string]$BinPath = ""
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '_icon.ps1')

$RepoDir = Split-Path -Parent $PSScriptRoot
$Iss = Join-Path $RepoDir 'packaging\windows\llm-usage-view.iss'

# ---- binary ----
if (-not $BinPath) {
    $candidates = @(
        (Join-Path $RepoDir '.output\release\zuv-server.exe'),
        (Join-Path $RepoDir 'server\target\release\zuv-server.exe')
    )
    foreach ($c in $candidates) { if (Test-Path $c) { $BinPath = $c; break } }
}
if (-not $BinPath -or -not (Test-Path $BinPath)) {
    throw "Chua co binary. Chay: cargo build --release --manifest-path server/Cargo.toml"
}
$BinPath = (Resolve-Path $BinPath).Path

# ---- version từ Cargo.toml ----
$cargoToml = Get-Content (Join-Path $RepoDir 'server\Cargo.toml') -Raw
if ($cargoToml -notmatch '(?m)^version\s*=\s*"([^"]+)"') {
    throw "Khong doc duoc version tu server/Cargo.toml"
}
$Version = $Matches[1]

# ---- icon ----
$png = Join-Path $RepoDir 'packaging\linux\llm-usage-view\usr\share\icons\hicolor\64x64\apps\llm-usage-view.png'
if (-not (Test-Path $png)) { throw "Thieu icon nguon: $png" }
$ico = Join-Path $RepoDir '.output\zuv.ico'
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $ico) | Out-Null
New-IcoFromPng -PngPath $png -OutPath $ico

# ---- ISCC ----
$iscc = $null
$cmd = Get-Command ISCC.exe -ErrorAction SilentlyContinue
if ($cmd) { $iscc = $cmd.Source }
if (-not $iscc) {
    $paths = @(
        (Join-Path $env:LOCALAPPDATA 'Programs\Inno Setup 6\ISCC.exe'),
        'C:\Program Files (x86)\Inno Setup 6\ISCC.exe',
        'C:\Program Files\Inno Setup 6\ISCC.exe'
    )
    foreach ($p in $paths) { if (Test-Path $p) { $iscc = $p; break } }
}
if (-not $iscc) {
    throw "Khong tim thay ISCC.exe. Cai Inno Setup 6: winget install JRSoftware.InnoSetup"
}

Write-Host "==> Inno Setup: $iscc" -ForegroundColor Cyan
Write-Host "==> binary:     $BinPath" -ForegroundColor Cyan
Write-Host "==> version:    $Version" -ForegroundColor Cyan

$dist = Join-Path $RepoDir 'dist'
New-Item -ItemType Directory -Force -Path $dist | Out-Null

$isccArgs = @(
    "/DMyAppVersion=$Version",
    "/DOutputDir=$dist",
    "/DSourceExe=$BinPath",
    "/DSourceIcon=$ico",
    $Iss
)
& $iscc @isccArgs
if ($LASTEXITCODE -ne 0) { throw "ISCC that bai (exit $LASTEXITCODE)" }

$out = Join-Path $dist "llm-usage-view_${Version}_x64_setup.exe"
if (-not (Test-Path $out)) { throw "Khong thay installer output: $out" }
$size = [math]::Round((Get-Item $out).Length / 1MB, 1)
Write-Host ""
Write-Host "Da build: $out ($size MB)" -ForegroundColor Green
