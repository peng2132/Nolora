param([string]$App, [string]$OutputFile)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class ShellIcon {
    [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] public struct Info {
        public IntPtr Icon; public int Image; public uint Attributes;
        [MarshalAs(UnmanagedType.ByValTStr,SizeConst=260)] public string DisplayName;
        [MarshalAs(UnmanagedType.ByValTStr,SizeConst=80)] public string TypeName;
    }
    [DllImport("shell32.dll",CharSet=CharSet.Unicode)] public static extern IntPtr SHGetFileInfo(string path,uint attrs,out Info info,uint size,uint flags);
    [DllImport("user32.dll")] public static extern bool DestroyIcon(IntPtr icon);
}
'@
$paths = @($App, "$env:WINDIR/explorer.exe", "$env:WINDIR/System32/notepad.exe")
$sizes = @(16,32)
$bitmap = [Drawing.Bitmap]::new(300,104)
$gfx = [Drawing.Graphics]::FromImage($bitmap)
try {
    $gfx.Clear([Drawing.Color]::FromArgb(245,245,245))
    for ($index=0; $index -lt $paths.Count; $index++) {
        for ($row=0; $row -lt $sizes.Count; $row++) {
            $size = $sizes[$row]
            $info = New-Object ShellIcon+Info
            $flags = if ($row -eq 0) { 257 } else { 256 }
            $result = [ShellIcon]::SHGetFileInfo($paths[$index],0,[ref]$info,[Runtime.InteropServices.Marshal]::SizeOf($info),$flags)
            if ($result -eq [IntPtr]::Zero -or $info.Icon -eq [IntPtr]::Zero) { throw 'Shell icon missing.' }
            try {
                $icon = [Drawing.Icon]::FromHandle($info.Icon)
                $rect = [Drawing.Rectangle]::new(100*$index + 50-$size/2,6 + $row*32,$size,$size)
                $gfx.DrawIcon($icon,$rect)
            } finally { $null=[ShellIcon]::DestroyIcon($info.Icon) }
        }
        $name = [IO.Path]::GetFileNameWithoutExtension($paths[$index])
        $gfx.DrawString($name,[Drawing.SystemFonts]::MessageBoxFont,[Drawing.Brushes]::Black,100*$index+27,77)
    }
    $bitmap.Save($OutputFile,[Drawing.Imaging.ImageFormat]::Png)
} finally { $gfx.Dispose(); $bitmap.Dispose() }
