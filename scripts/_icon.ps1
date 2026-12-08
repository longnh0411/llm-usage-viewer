# Helper dùng chung: tạo file .ico nhiều kích thước từ 1 ảnh PNG.
# Dot-source: . "$PSScriptRoot\_icon.ps1"

function New-IcoFromPng {
    param([string]$PngPath, [string]$OutPath)

    Add-Type -AssemblyName System.Drawing
    $img = [System.Drawing.Image]::FromFile($PngPath)
    try {
        $sizes = 16, 32, 48, 64, 128, 256
        $pngs = @()
        foreach ($s in $sizes) {
            $bmp = New-Object System.Drawing.Bitmap $s, $s
            try {
                $g = [System.Drawing.Graphics]::FromImage($bmp)
                try {
                    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
                    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
                    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
                    $g.DrawImage($img, 0, 0, $s, $s)
                } finally { $g.Dispose() }
                $ms = New-Object System.IO.MemoryStream
                try {
                    $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
                    $pngs += , ($ms.ToArray())
                } finally { $ms.Dispose() }
            } finally { $bmp.Dispose() }
        }

        $fs = [System.IO.File]::Create($OutPath)
        try {
            $bw = New-Object System.IO.BinaryWriter $fs
            try {
                $bw.Write([UInt16]0); $bw.Write([UInt16]1); $bw.Write([UInt16]$sizes.Count)
                $offset = 6 + 16 * $sizes.Count
                for ($i = 0; $i -lt $sizes.Count; $i++) {
                    $s = $sizes[$i]; $data = $pngs[$i]
                    $dim = $s
                    if ($s -ge 256) { $dim = 0 }
                    $bw.Write([Byte]$dim); $bw.Write([Byte]$dim)
                    $bw.Write([Byte]0); $bw.Write([Byte]0)
                    $bw.Write([UInt16]1); $bw.Write([UInt16]32)
                    $bw.Write([UInt32]$data.Length); $bw.Write([UInt32]$offset)
                    $offset += $data.Length
                }
                foreach ($d in $pngs) { $bw.Write($d) }
            } finally { $bw.Dispose() }
        } finally { $fs.Dispose() }
    } finally { $img.Dispose() }
}
