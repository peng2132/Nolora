param([string]$App, [string]$OutputFile)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class ShellIcon {
    [DllImport("shell32.dll",CharSet=CharSet.Unicode)] public static extern uint ExtractIconEx(string path,int index,out IntPtr large,out IntPtr small,uint count);
    [DllImport("user32.dll")] public static extern bool DestroyIcon(IntPtr icon);
}
'@
$paths = @($App, (Join-Path $env:WINDIR 'explorer.exe'), (Join-Path $env:WINDIR 'System32\cmd.exe'))
$sizes = @(16,32)
$bitmap = [Drawing.Bitmap]::new(300,104)
$gfx = [Drawing.Graphics]::FromImage($bitmap)
try {
    $gfx.Clear([Drawing.Color]::FromArgb(245,245,245))
    for ($index=0; $index -lt $paths.Count; $index++) {
        $file = (Get-Item -LiteralPath $paths[$index]).FullName
        $large = [IntPtr]::Zero
        $small = [IntPtr]::Zero
        $count = [ShellIcon]::ExtractIconEx($file,0,[ref]$large,[ref]$small,1)
        if ($count -eq 0 -or $small -eq [IntPtr]::Zero -or $large -eq [IntPtr]::Zero) { throw "No small and large icon in $file" }
        try {
            $handles = @($small,$large)
            for ($row=0; $row -lt $sizes.Count; $row++) {
                $size = $sizes[$row]
                $icon = [Drawing.Icon]::FromHandle($handles[$row])
                $rect = [Drawing.Rectangle]::new(100*$index + 50-$size/2,6 + $row*32,$size,$size)
                $gfx.DrawIcon($icon,$rect)
            }
        } finally {
            $null=[ShellIcon]::DestroyIcon($large)
            $null=[ShellIcon]::DestroyIcon($small)
        }
        $name = [IO.Path]::GetFileNameWithoutExtension($paths[$index])
        $gfx.DrawString($name,[Drawing.SystemFonts]::MessageBoxFont,[Drawing.Brushes]::Black,100*$index+27,77)
    }
    $bitmap.Save($OutputFile,[Drawing.Imaging.ImageFormat]::Png)
} finally { $gfx.Dispose(); $bitmap.Dispose() }
