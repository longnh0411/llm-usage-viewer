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

function Start-Server {
    if (Test-Port $Port) { return $true }   # server da chay tu truoc
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName         = 'cmd.exe'
    $psi.Arguments        = "/c bun --bun next start -H 127.0.0.1 -p $Port > `"$LogFile`" 2>&1"
    $psi.WorkingDirectory = $RepoDir
    $psi.UseShellExecute  = $false
    $psi.CreateNoWindow   = $true
    $global:ServerProc    = [System.Diagnostics.Process]::Start($psi)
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
