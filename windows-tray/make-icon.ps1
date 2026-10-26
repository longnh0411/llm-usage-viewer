# Ve icon tray: 3 cot bieu do (xanh - cam - xanh duong) tren nen trong suot,
# dam hon va de nhin tren taskbar toi/sang. Khong dung anh app/icon.png vi
# nen den cua no chim vao taskbar Windows 11.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$dst = Join-Path $here 'app.ico'

$bmp = New-Object System.Drawing.Bitmap 48, 48
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.Clear([System.Drawing.Color]::Transparent)

# 3 cot: chieu cao khac nhau nhu bieu do token
$bars = @(
    @{ x = 5;  w = 12; y = 20; color = [System.Drawing.Color]::FromArgb(255, 52, 211, 153) },   # green
    @{ x = 19; w = 12; y = 8;  color = [System.Drawing.Color]::FromArgb(255, 245, 158, 11) },   # orange
    @{ x = 33; w = 12; y = 26; color = [System.Drawing.Color]::FromArgb(255, 59, 130, 246) }    # blue
)
$baseY = 44   # day chung
foreach ($b in $bars) {
    $rect = New-Object System.Drawing.Rectangle $b.x, $b.y, $b.w, ($baseY - $b.y)
    $brush = New-Object System.Drawing.SolidBrush $b.color
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $r = 3
    $path.AddArc($rect.X, $rect.Y, 2*$r, 2*$r, 180, 90)
    $path.AddArc($rect.Right - 2*$r, $rect.Y, 2*$r, 2*$r, 270, 90)
    $path.AddArc($rect.Right - 2*$r, $rect.Bottom - 2*$r, 2*$r, 2*$r, 0, 90)
    $path.AddArc($rect.X, $rect.Bottom - 2*$r, 2*$r, 2*$r, 90, 90)
    $path.CloseFigure()
    $g.FillPath($brush, $path)
    $brush.Dispose()
    $path.Dispose()
}

$hIcon = $bmp.GetHicon()
$icon = [System.Drawing.Icon]::FromHandle($hIcon)
$fs = [System.IO.File]::Create($dst)
$icon.Save($fs)
$fs.Close()

Write-Output "OK $dst ($((Get-Item $dst).Length) bytes)"
