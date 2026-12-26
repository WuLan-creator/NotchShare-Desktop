$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).Path
$source = Join-Path $root 'ui\app\island-studio\primary-frame.cs'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $compiler -PathType Leaf)) { throw 'Missing .NET Framework x64 compiler' }
$directory = Join-Path $root '.local\windows-console'
foreach ($path in @((Join-Path $root '.local'), $directory)) {
    if (-not (Test-Path -LiteralPath $path)) { [void][IO.Directory]::CreateDirectory($path) }
    $item = Get-Item -LiteralPath $path -Force
    if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Expected a local build directory'
    }
}
$destination = Join-Path $directory 'NotchShare.Screen.exe'
if ((Test-Path -LiteralPath $destination) -and
    ((Get-Item -LiteralPath $destination -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Unexpected build output link'
}
& $compiler /nologo /noconfig /target:exe /platform:x64 /debug- /optimize+ /warnaserror+ /reference:System.dll /reference:System.Drawing.dll "/out:$destination" $source
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $destination -PathType Leaf)) {
    throw 'NotchShare.Screen compilation failed'
}
Get-FileHash -LiteralPath $destination -Algorithm SHA256
