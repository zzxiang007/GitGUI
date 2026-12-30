# 编译安装位置选择器（依赖系统自带的 .NET Framework 4.8 csc）
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent (Split-Path -Parent $here)
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { throw "找不到 csc.exe：$csc" }

$src = Join-Path $here 'GitGUIPicker.cs'
$out = Join-Path $here 'GitGUIPicker.exe'
$icon = Join-Path $root 'build\icon.ico'

& $csc /nologo /target:winexe /optimize+ /platform:x64 "/win32icon:$icon" `
  /r:System.Windows.Forms.dll /r:System.Drawing.dll "/out:$out" $src
if ($LASTEXITCODE -ne 0) { throw "csc 编译失败（exit $LASTEXITCODE）" }
Get-Item $out | Select-Object FullName, Length, LastWriteTime