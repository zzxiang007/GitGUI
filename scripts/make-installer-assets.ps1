param(
  [string]$OutDir = (Join-Path $PSScriptRoot '..\build'),
  [string]$Version = ''
)
$ErrorActionPreference = 'Stop'
if (-not $Version) {
  $Version = (Get-Content (Join-Path $PSScriptRoot '..\package.json') -Raw | ConvertFrom-Json).version
}
Add-Type -AssemblyName System.Drawing
$OutDir = (Resolve-Path $OutDir).Path
$iconPath = Join-Path $OutDir 'icon.png'

$C = @{
  Ink    = [System.Drawing.ColorTranslator]::FromHtml('#1d1d1f')
  Ink2   = [System.Drawing.ColorTranslator]::FromHtml('#48484d')
  Ink3   = [System.Drawing.ColorTranslator]::FromHtml('#6e6e73')
  Blue   = [System.Drawing.ColorTranslator]::FromHtml('#0a7aff')
  BlueTop= [System.Drawing.ColorTranslator]::FromHtml('#3b9cff')
  BlueBd = [System.Drawing.ColorTranslator]::FromHtml('#006ee6')
  Red    = [System.Drawing.ColorTranslator]::FromHtml('#d1382e')
  RedBd  = [System.Drawing.ColorTranslator]::FromHtml('#e3c3c0')
  Border = [System.Drawing.ColorTranslator]::FromHtml('#c9c9cf')
  Circle = [System.Drawing.ColorTranslator]::FromHtml('#b6b6bc')
  White  = [System.Drawing.Color]::White
}

$FontDir = Join-Path $OutDir 'fonts'
$script:FontCollections = @()
$script:Fonts = @{}
foreach ($pair in @(@('Regular', 'HarmonyOS-Sans-SC-Regular.ttf', [System.Drawing.FontStyle]::Regular),
                    @('Medium', 'HarmonyOS-Sans-SC-Medium.ttf', [System.Drawing.FontStyle]::Regular),
                    @('Semibold', 'HarmonyOS-Sans-SC-Bold.ttf', [System.Drawing.FontStyle]::Bold))) {
  $file = Join-Path $FontDir $pair[1]
  if (-not (Test-Path -LiteralPath $file)) { throw "missing bundled font: $file" }
  $pfc = New-Object System.Drawing.Text.PrivateFontCollection
  $pfc.AddFontFile($file)
  $script:FontCollections += $pfc
  $script:Fonts[$pair[0]] = @{ Family = $pfc.Families[0]; Style = $pair[2] }
}

function New-Font([string]$Weight, [single]$Pt) {
  $spec = $script:Fonts[$Weight]
  return New-Object System.Drawing.Font($spec.Family, $Pt, $spec.Style, [System.Drawing.GraphicsUnit]::Point)
}

function New-Graphics([System.Drawing.Bitmap]$Bmp) {
  $g = [System.Drawing.Graphics]::FromImage($Bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::ClearTypeGridFit
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  return $g
}

function New-Canvas([int]$W, [int]$H, [System.Drawing.Color]$Bg) {
  $bmp = New-Object System.Drawing.Bitmap($W, $H)
  $bmp.SetResolution(192, 192)
  $g = New-Graphics $bmp
  $g.Clear($Bg)
  return [pscustomobject]@{ Bmp = $bmp; G = $g }
}

function New-RoundPath([single]$X, [single]$Y, [single]$W, [single]$H, [single]$R) {
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = [Math]::Min($R * 2, [Math]::Min($W, $H))
  if ($d -le 0) { $p.AddRectangle([System.Drawing.RectangleF]::new($X, $Y, $W, $H)); return $p }
  $p.AddArc($X, $Y, $d, $d, 180, 90)
  $p.AddArc($X + $W - $d, $Y, $d, $d, 270, 90)
  $p.AddArc($X + $W - $d, $Y + $H - $d, $d, $d, 0, 90)
  $p.AddArc($X, $Y + $H - $d, $d, $d, 90, 90)
  $p.CloseFigure()
  return $p
}

function Fill-Round([System.Drawing.Graphics]$G, [single]$X, [single]$Y, [single]$W, [single]$H, [single]$R, [System.Drawing.Color]$Color) {
  $b = New-Object System.Drawing.SolidBrush($Color)
  $p = $null
  if ($R -le 0) { $G.FillRectangle($b, $X, $Y, $W, $H) }
  else { $p = New-RoundPath $X $Y $W $H $R; $G.FillPath($b, $p) }
  $b.Dispose(); if ($p) { $p.Dispose() }
}

function Fill-RoundGrad([System.Drawing.Graphics]$G, [single]$X, [single]$Y, [single]$W, [single]$H, [single]$R, [System.Drawing.Color]$Top, [System.Drawing.Color]$Bottom) {
  $p = New-RoundPath $X $Y $W $H $R
  $b = New-Object System.Drawing.Drawing2D.LinearGradientBrush([System.Drawing.RectangleF]::new($X, $Y, $W, $H), $Top, $Bottom, [System.Drawing.Drawing2D.LinearGradientMode]::Vertical)
  $G.FillPath($b, $p)
  $b.Dispose(); $p.Dispose()
}

function Stroke-Round([System.Drawing.Graphics]$G, [single]$X, [single]$Y, [single]$W, [single]$H, [single]$R, [System.Drawing.Color]$Color, [single]$Width) {
  $p = New-RoundPath $X $Y $W $H $R
  $pen = New-Object System.Drawing.Pen($Color, $Width)
  $G.DrawPath($pen, $p)
  $pen.Dispose(); $p.Dispose()
}

function Draw-Text([System.Drawing.Graphics]$G, [string]$Text, [string]$Weight, [single]$Pt, [System.Drawing.Color]$Color, [single]$X, [single]$Y, [single]$W = 10000, [single]$H = 300, [string]$HAlign = 'Near', [string]$VAlign = 'Near') {
  $font = New-Font $Weight $Pt
  $fmt = [System.Drawing.StringFormat]::GenericTypographic.Clone()
  $fmt.Alignment = [System.Drawing.StringAlignment]::$HAlign
  $fmt.LineAlignment = [System.Drawing.StringAlignment]::$VAlign
  $fmt.FormatFlags = $fmt.FormatFlags -bor [System.Drawing.StringFormatFlags]::NoWrap
  $fmt.Trimming = [System.Drawing.StringTrimming]::None
  $brush = New-Object System.Drawing.SolidBrush($Color)
  if ($VAlign -eq 'Center') { $Y -= 120; $H += 240 }
  $G.DrawString($Text, $font, $brush, [System.Drawing.RectangleF]::new($X, $Y, $W, $H), $fmt)
  $brush.Dispose(); $fmt.Dispose(); $font.Dispose()
}

function Measure-Text([string]$Text, [string]$Weight, [single]$Pt) {
  $font = New-Font $Weight $Pt
  $fmt = [System.Drawing.StringFormat]::GenericTypographic.Clone()
  $fmt.FormatFlags = $fmt.FormatFlags -bor [System.Drawing.StringFormatFlags]::NoWrap
  $bmp = New-Object System.Drawing.Bitmap(8, 8)
  $bmp.SetResolution(192, 192)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $sz = $g.MeasureString($Text, $font, 10000, $fmt)
  $g.Dispose(); $bmp.Dispose(); $fmt.Dispose(); $font.Dispose()
  return $sz.Width
}

function Save-Bmp([System.Drawing.Bitmap]$Bmp, [string]$Name) {
  $p = Join-Path $OutDir $Name
  $Bmp.Save($p, [System.Drawing.Imaging.ImageFormat]::Bmp)
  return $p
}

function Save-Preview([System.Drawing.Bitmap]$Bmp, [string]$Name) {
  $p = Join-Path $env:TEMP $Name
  $Bmp.Save($p, [System.Drawing.Imaging.ImageFormat]::Png)
  return $p
}

function Paste-Bmp([System.Drawing.Graphics]$G, [string]$File, [int]$X, [int]$Y, [int]$W, [int]$H) {
  $img = [System.Drawing.Image]::FromFile((Join-Path $OutDir $File))
  $G.DrawImage($img, $X, $Y, $W, $H)
  $img.Dispose()
}

function Draw-Hero([System.Drawing.Graphics]$G, [int]$IconTop) {
  # 对齐图标可见边界（icon.png 四周有 40/512 透明留白），只向下扩散的极轻投影
  for ($i = 4; $i -ge 1; $i--) {
    Fill-Round $G (545.5 - $i) ($IconTop + 23.5 - $i) (188.7 + $i * 2) (188.7 + $i * 2) (47 + $i) ([System.Drawing.Color]::FromArgb(5, 0, 0, 0))
  }
  $icon = [System.Drawing.Image]::FromFile($iconPath)
  $G.DrawImage($icon, 528, $IconTop, 224, 224)
  $icon.Dispose()
}

function New-Page([int]$IconTop) {
  $cv = New-Canvas 1280 880 $C.White
  if ($IconTop -ge 0) { Draw-Hero $cv.G $IconTop }
  return $cv
}

function New-ButtonBitmap([string]$Name, [int]$WL, [int]$HL, [string]$Text, [string]$Kind, [string]$Weight, [single]$Pt) {
  $w = $WL * 2; $h = $HL * 2
  $cv = New-Canvas $w $h $C.White
  $g = $cv.G
  $r = if ($HL -ge 32) { 14 } else { 10 }
  switch ($Kind) {
    'primary' {
      Fill-RoundGrad $g 1 1 ($w - 2) ($h - 2) $r $C.BlueTop $C.Blue
      Stroke-Round $g 1 1 ($w - 2) ($h - 2) $r $C.BlueBd 1.5
      Draw-Text $g $Text 'Semibold' $Pt $C.White 0 0 $w $h 'Center' 'Center'
    }
    'secondary' {
      Fill-RoundGrad $g 1 1 ($w - 2) ($h - 2) $r ([System.Drawing.Color]::White) ([System.Drawing.ColorTranslator]::FromHtml('#f7f7f9'))
      Stroke-Round $g 1 1 ($w - 2) ($h - 2) $r $C.Border 1.5
      Draw-Text $g $Text 'Medium' $Pt $C.Ink 0 0 $w $h 'Center' 'Center'
    }
    'link' {
      Draw-Text $g $Text 'Medium' $Pt $C.Blue 0 0 $w $h 'Center' 'Center'
    }
    'danger' {
      Fill-RoundGrad $g 1 1 ($w - 2) ($h - 2) $r ([System.Drawing.Color]::White) ([System.Drawing.ColorTranslator]::FromHtml('#f7f7f9'))
      Stroke-Round $g 1 1 ($w - 2) ($h - 2) $r $C.Border 1.5
      Draw-Text $g $Text 'Medium' $Pt $C.Red 0 0 $w $h 'Center' 'Center'
    }
  }
  $path = Save-Bmp $cv.Bmp $Name
  $cv.Bmp.Dispose()
  return $path
}

function New-CheckBitmap([string]$Name, [bool]$Checked) {
  $w = 360; $h = 48
  $cv = New-Canvas $w $h $C.White
  $g = $cv.G
  $label = '立即启动 GitGUI'
  $textW = Measure-Text $label 'Regular' 9.5
  $contentW = 32 + 12 + $textW
  $sx = [int][Math]::Round(($w - $contentW) / 2)
  $cy = 8
  if ($Checked) {
    Fill-Round $g $sx $cy 32 32 8 $C.Blue
    $pen = New-Object System.Drawing.Pen($C.White, 4.5)
    $pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
    $pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
    $pen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
    $pts = [System.Drawing.PointF[]]@(
      [System.Drawing.PointF]::new($sx + 8, $cy + 16),
      [System.Drawing.PointF]::new($sx + 14, $cy + 22),
      [System.Drawing.PointF]::new($sx + 24, $cy + 10)
    )
    $g.DrawLines($pen, $pts); $pen.Dispose()
  } else {
    Fill-Round $g ($sx + 1.5) ($cy + 1.5) 29 29 8 $C.White
    Stroke-Round $g ($sx + 1.5) ($cy + 1.5) 29 29 8 $C.Circle 2
  }
  Draw-Text $g $label 'Regular' 9.5 $C.Ink ($sx + 44) 0 ($w - $sx - 44) $h 'Near' 'Center'
  $path = Save-Bmp $cv.Bmp $Name
  $cv.Bmp.Dispose()
  return $path
}

# ---------- 按钮与控件切片（88×32 逻辑尺寸，macOS 圆润按钮） ----------
New-ButtonBitmap 'btn-primary-install.bmp' 88 32 '安装' 'primary' 'Medium' 10 | Out-Null
New-ButtonBitmap 'btn-primary-done.bmp' 88 32 '完成' 'primary' 'Medium' 10 | Out-Null
New-ButtonBitmap 'btn-secondary-cancel.bmp' 88 32 '取消' 'secondary' 'Medium' 10 | Out-Null
New-ButtonBitmap 'btn-danger-uninstall.bmp' 88 32 '卸载' 'danger' 'Medium' 10 | Out-Null
New-ButtonBitmap 'btn-change.bmp' 104 24 '更改安装位置' 'link' 'Medium' 9.5 | Out-Null
New-CheckBitmap 'check-on.bmp' $true | Out-Null
New-CheckBitmap 'check-off.bmp' $false | Out-Null

# ---------- 1) 安装页 ----------
$cv = New-Page 96
$g = $cv.G
Draw-Text $g 'GitGUI' 'Semibold' 21 $C.Ink 140 332 1000 72 'Center' 'Center'
Draw-Text $g "版本 $Version" 'Regular' 9 $C.Ink3 140 404 1000 40 'Center' 'Center'
Save-Bmp $cv.Bmp 'installer-install.bmp' | Out-Null
Paste-Bmp $g 'btn-change.bmp' 536 548 208 48
Paste-Bmp $g 'btn-secondary-cancel.bmp' 452 768 176 64
Paste-Bmp $g 'btn-primary-install.bmp' 652 768 176 64
Save-Preview $cv.Bmp 'installer-preview-install.png' | Out-Null
$g.Dispose(); $cv.Bmp.Dispose()

# ---------- 2) 完成页 ----------
$cv = New-Page 96
$g = $cv.G
Draw-Text $g '安装完成' 'Semibold' 21 $C.Ink 140 332 1000 72 'Center' 'Center'
Save-Bmp $cv.Bmp 'installer-finish.bmp' | Out-Null
Paste-Bmp $g 'check-on.bmp' 460 440 360 48
Paste-Bmp $g 'btn-primary-done.bmp' 552 768 176 64
Save-Preview $cv.Bmp 'installer-preview-finish.png' | Out-Null
$g.Dispose(); $cv.Bmp.Dispose()

# ---------- 3) 安装进度页（进度条填充由安装器动态绘制） ----------
$cv = New-Page 96
$g = $cv.G
Draw-Text $g '正在安装 GitGUI' 'Semibold' 21 $C.Ink 140 332 1000 72 'Center' 'Center'
Fill-Round $g 360 488 560 12 6 ([System.Drawing.ColorTranslator]::FromHtml('#ececf1'))
Save-Bmp $cv.Bmp 'installer-progress.bmp' | Out-Null
Save-Preview $cv.Bmp 'installer-preview-progress.png' | Out-Null
$g.Dispose(); $cv.Bmp.Dispose()

# ---------- 4) 卸载确认页 ----------
$cv = New-Page 96
$g = $cv.G
Draw-Text $g '卸载 GitGUI' 'Semibold' 21 $C.Ink 140 332 1000 72 'Center' 'Center'
Draw-Text $g '将移除程序、快捷方式、缓存与应用数据，仓库与 Git 配置不受影响。' 'Regular' 9.5 $C.Ink3 140 402 1000 44 'Center' 'Center'
Save-Bmp $cv.Bmp 'installer-uninstall.bmp' | Out-Null
Paste-Bmp $g 'btn-secondary-cancel.bmp' 452 768 176 64
Paste-Bmp $g 'btn-danger-uninstall.bmp' 652 768 176 64
Save-Preview $cv.Bmp 'installer-preview-uninstall.png' | Out-Null
$g.Dispose(); $cv.Bmp.Dispose()

# ---------- 5) 卸载完成页 ----------
$cv = New-Page 96
$g = $cv.G
Draw-Text $g '已卸载 GitGUI' 'Semibold' 21 $C.Ink 140 332 1000 72 'Center' 'Center'
Draw-Text $g '程序、快捷方式、缓存与应用数据已全部移除。' 'Regular' 9.5 $C.Ink3 140 402 1000 44 'Center' 'Center'
Save-Bmp $cv.Bmp 'installer-uninstalled.bmp' | Out-Null
Paste-Bmp $g 'btn-primary-done.bmp' 552 768 176 64
Save-Preview $cv.Bmp 'installer-preview-uninstalled.png' | Out-Null
$g.Dispose(); $cv.Bmp.Dispose()

Write-Output "assets written to $OutDir"