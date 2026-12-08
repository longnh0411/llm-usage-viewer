# Cài ZCode Usage Viewer trên Windows: copy binary, tạo icon, shortcut
# Desktop/Start Menu và entry "Apps & features" để gỡ.
#
#   .\scripts\install-windows.ps1                 # cài
#   .\scripts\install-windows.ps1 -BinPath <exe>  # dùng binary chỉ định
#
# Binary mặc định: .output\release\zuv-server.exe (fallback server\target\release).

param(
    [string]$BinPath = "",
    [string]$InstallDir = "$env:LOCALAPPDATA\Programs\zcode-usage-viewer",
    [switch]$NoDesktopShortcut,
    [switch]$NoStartMenuShortcut
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
. (Join-Path $PSScriptRoot '_icon.ps1')

$RepoDir = Split-Path -Parent $PSScriptRoot
$AppName = "ZCode Usage Viewer"

function Resolve-BinPath {
    param([string]$Path)
    if ($Path) { return $Path }
    $candidates = @(
        (Join-Path $RepoDir '.output\release\zuv-server.exe'),
        (Join-Path $RepoDir 'server\target\release\zuv-server.exe')
    )
    foreach ($c in $candidates) { if (Test-Path $c) { return $c } }
    return $null
}

function New-Shortcut {
    param(
        [string]$Path,
        [string]$TargetPath,
        [string]$Arguments = "",
        [string]$WorkingDirectory,
        [string]$IconLocation
    )
    $shell = New-Object -ComObject WScript.Shell
    $lnk = $shell.CreateShortcut($Path)
    $lnk.TargetPath = $TargetPath
    $lnk.Arguments = $Arguments
    $lnk.WorkingDirectory = $WorkingDirectory
    $lnk.IconLocation = "$IconLocation,0"
    $lnk.Description = $AppName
    $lnk.Save()
}

function Write-Uninstaller {
    param([string]$Path)
    $content = @'
# Gỡ ZCode Usage Viewer (do installer sinh ra).
param([switch]$RemoveData)
$ErrorActionPreference = 'SilentlyContinue'
$dir = Split-Path -Parent $PSCommandPath
Get-Process zuv-server | Stop-Process -Force
Remove-Item (Join-Path ([Environment]::GetFolderPath('Desktop')) 'ZCode Usage Viewer.lnk') -Force
Remove-Item (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\ZCode Usage Viewer.lnk') -Force
Remove-Item 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\zcode-usage-viewer' -Recurse -Force
if ($RemoveData) {
    Remove-Item (Join-Path $env:APPDATA 'zcode-usage-viewer') -Recurse -Force
}
# Xoá thư mục cài sau khi script thoát (script đang bị khoá bởi chính nó).
Start-Process -WindowStyle Hidden -FilePath 'cmd.exe' -ArgumentList '/c', "timeout /t 2 >nul & rmdir /s /q `"$dir`""
'@
    Set-Content -Path $Path -Value $content -Encoding UTF8
}

# ---- 1. binary ----
$bin = Resolve-BinPath $BinPath
if (-not $bin -or -not (Test-Path $bin)) {
    throw "Chua co binary. Chay: cargo build --release --manifest-path server/Cargo.toml"
}
$bin = (Resolve-Path $bin).Path

# ---- 2. copy ----
if (Get-Process zuv-server -ErrorAction SilentlyContinue) {
    Write-Host "==> dang tat ban app cu..." -ForegroundColor Yellow
    Get-Process zuv-server | Stop-Process -Force
    Start-Sleep -Milliseconds 500
}
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
$exe = Join-Path $InstallDir 'zuv-server.exe'
Copy-Item $bin $exe -Force

# ---- 3. icon ----
$ico = Join-Path $InstallDir 'zuv.ico'
$png = Join-Path $RepoDir 'packaging\linux\zcode-usage-viewer\usr\share\icons\hicolor\64x64\apps\zcode-usage-viewer.png'
if (Test-Path $png) {
    New-IcoFromPng -PngPath $png -OutPath $ico
} else {
    Write-Host "==> khong thay icon nguon, dung icon mac dinh cua Windows" -ForegroundColor Yellow
    $ico = $exe
}

# ---- 4. shortcut ----
# App tự ẩn console khi mở như GUI (xem hide_own_console trong main.rs).
$target = $exe
$args = ""

if (-not $NoDesktopShortcut) {
    $desktop = [Environment]::GetFolderPath('Desktop')
    New-Shortcut -Path (Join-Path $desktop "$AppName.lnk") -TargetPath $target -Arguments $args `
        -WorkingDirectory $InstallDir -IconLocation $ico
    Write-Host "==> shortcut Desktop: $(Join-Path $desktop "$AppName.lnk")" -ForegroundColor Green
}

if (-not $NoStartMenuShortcut) {
    $startMenu = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
    New-Shortcut -Path (Join-Path $startMenu "$AppName.lnk") -TargetPath $target -Arguments $args `
        -WorkingDirectory $InstallDir -IconLocation $ico
    Write-Host "==> shortcut Start Menu: $(Join-Path $startMenu "$AppName.lnk")" -ForegroundColor Green
}

# ---- 5. uninstaller + entry trong Apps & features ----
$uninstaller = Join-Path $InstallDir 'uninstall-windows.ps1'
Write-Uninstaller -Path $uninstaller
$regKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\zcode-usage-viewer'
New-Item -Path $regKey -Force | Out-Null
Set-ItemProperty -Path $regKey -Name DisplayName -Value $AppName
Set-ItemProperty -Path $regKey -Name DisplayVersion -Value '0.1.0'
Set-ItemProperty -Path $regKey -Name Publisher -Value 'LongNH94'
Set-ItemProperty -Path $regKey -Name DisplayIcon -Value $ico
Set-ItemProperty -Path $regKey -Name InstallLocation -Value $InstallDir
Set-ItemProperty -Path $regKey -Name UninstallString -Value `
    "powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$uninstaller`""

Write-Host ""
Write-Host "Da cai: $exe" -ForegroundColor Cyan
Write-Host "Go cai dat: Settings > Apps > $AppName, hoac chay: $uninstaller"
