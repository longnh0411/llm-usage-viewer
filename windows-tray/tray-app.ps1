# LLM Usage Viewer - system tray app cho Windows
# - Tu khoi dong Next.js server o che do production (next start -p 3111)
# - Click trai vao icon tray  -> mo trang trong browser
# - Click phai               -> menu: Open page / Restart server / Exit
# - Duoc khoi dong boi shortcut trong thu muc Startup (tray-app.vbs)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

# ===== Cau hinh =====
$Here            = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoDir         = Split-Path -Parent $Here
$Port            = 3111
$Url             = "http://127.0.0.1:$Port"
$LogFile         = Join-Path $Here 'server.log'
$ErrorLogFile    = Join-Path $Here 'server.err.log'
$AutoOpenOnStart = $false   # $true neu muon tu mo browser ngay khi may khoi dong

# Chi cho phep 1 instance tray
$mutex = New-Object System.Threading.Mutex($false, 'Local\LLMUsageViewerTray')
if (-not $mutex.WaitOne(0, $false)) { exit }

function Test-Port {
    param([int]$p)
    try {
        $client = New-Object System.Net.Sockets.TcpClient
        $client.Connect('127.0.0.1', $p)
        $client.Close()
        return $true
    } catch { return $false }
}

# Trai co the chay tu truoc khi Bun duoc cai -> PATH cu no khong co "bun".
# Do lai cac vi tri cai dat pho bien truoc khi fail.
function Resolve-Bun {
    $cmd = Get-Command bun -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $candidates = @(
        "$env:USERPROFILE\.bun\bin\bun.exe",
        "$env:LOCALAPPDATA\Microsoft\WinGet\Packages\Oven-sh.Bun_Microsoft.Winget.Source_8wekyb3d8bbwe\bun-windows-x64\bun.exe",
        "$env:LOCALAPPDATA\Programs\bun\bun.exe",
        "$env:ProgramFiles\bun\bun.exe"
    )
    foreach ($c in $candidates) {
        if (Test-Path $c) { return $c }
    }
    # fallback: quet trong thu muc WinGet Packages
    $found = Get-ChildItem "$env:LOCALAPPDATA\Microsoft\WinGet\Packages" -Filter 'bun.exe' -Recurse -ErrorAction SilentlyContinue |
             Select-Object -First 1
    if ($found) { return $found.FullName }
    return $null
}

function Start-Server {
    if (Test-Port $Port) { return $true }   # server da chay tu truoc
    $bun = Resolve-Bun
    if (-not $bun) {
        Add-Content $LogFile "Khong tim thay bun. Cai Bun 1.4+ roi thu lai.`r`n"
        return $false
    }
    # Chay bun truc tiep (khong qua cmd.exe): cmd.exe khong co console se treo
    # khi Start duoi ProcessStartInfo. Redirect bang Start-Process de ghi log.
    $global:ServerProc = Start-Process -FilePath $bun `
        -ArgumentList '--bun','next','start','-H','127.0.0.1','-p',$Port `
        -WorkingDirectory $RepoDir `
        -RedirectStandardOutput $LogFile `
        -RedirectStandardError $ErrorLogFile `
        -WindowStyle Hidden -PassThru
    for ($i = 0; $i -lt 90; $i++) {
        Start-Sleep -Seconds 1
        if (Test-Port $Port) { return $true }
        if ($global:ServerProc.HasExited) { return $false }
    }
    return (Test-Port $Port)
}

function Stop-Server {
    if ($global:ServerProc -and -not $global:ServerProc.HasExited) {
        & taskkill /PID $global:ServerProc.Id /T /F 2>$null | Out-Null
    }
    $global:ServerProc = $null
}

# ===== Tray icon =====
$icon = New-Object System.Drawing.Icon (Join-Path $Here 'app.ico')
$notify = New-Object System.Windows.Forms.NotifyIcon
$notify.Icon   = $icon
$notify.Text   = 'LLM Usage Viewer - starting...'
$notify.Visible = $true

$menu = New-Object System.Windows.Forms.ContextMenuStrip

$openItem = New-Object System.Windows.Forms.ToolStripMenuItem 'Open page'
$openItem.add_Click({ Start-Process $Url })
[void]$menu.Items.Add($openItem)

$restartItem = New-Object System.Windows.Forms.ToolStripMenuItem 'Restart server'
$restartItem.add_Click({
    Stop-Server
    if (Start-Server) {
        $notify.ShowBalloonTip(3000, 'LLM Usage Viewer', "Server restarted at $Url", 'Info')
    } else {
        $notify.ShowBalloonTip(5000, 'LLM Usage Viewer', "Failed to start server - see $LogFile", 'Error')
    }
})
[void]$menu.Items.Add($restartItem)

[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))

$exitItem = New-Object System.Windows.Forms.ToolStripMenuItem 'Exit'
$exitItem.add_Click({
    Stop-Server
    $notify.Visible = $false
    $notify.Dispose()
    [System.Windows.Forms.Application]::Exit()
})
[void]$menu.Items.Add($exitItem)

$notify.ContextMenuStrip = $menu
$notify.add_MouseClick({
    if ($_.Button -eq [System.Windows.Forms.MouseButtons]::Left) { Start-Process $Url }
})

# ===== Khoi dong =====
if (Start-Server) {
    $notify.Text = "LLM Usage Viewer - $Url"
    if ($AutoOpenOnStart) { Start-Process $Url }
    $notify.ShowBalloonTip(3000, 'LLM Usage Viewer', "Running at $Url", 'Info')
} else {
    $notify.Text = 'LLM Usage Viewer - server failed'
    $notify.ShowBalloonTip(6000, 'LLM Usage Viewer', "Failed to start server - see $LogFile", 'Error')
}

[System.Windows.Forms.Application]::Run()

$notify.Dispose()
$icon.Dispose()
$mutex.ReleaseMutex()
