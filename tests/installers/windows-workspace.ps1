param(
    [Parameter(Mandatory)][string]$OutputFile,
    [Parameter(Mandatory)][string]$NavigationColor
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class WorkspaceFrame {
    [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] public struct Point { public int X, Y; }
    [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
    [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr hwnd, ref Point origin);
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hwnd, IntPtr dc, uint flags);
}
'@
$null = [WorkspaceFrame]::SetThreadDpiAwarenessContext([IntPtr](-4))
$app = @(Get-Process -Name Nolora | Where-Object MainWindowHandle -ne 0)
if ($app.Count -ne 1) { throw 'Expected one visible Nolora window on the disposable runner.' }
$handle = $app[0].MainWindowHandle
$bounds = New-Object WorkspaceFrame+Rect
$client = New-Object WorkspaceFrame+Point
if (![WorkspaceFrame]::GetWindowRect($handle, [ref]$bounds) -or ![WorkspaceFrame]::ClientToScreen($handle, [ref]$client)) {
    throw 'Could not locate the native caption.'
}
$bitmap = [Drawing.Bitmap]::new($bounds.Right - $bounds.Left, $bounds.Bottom - $bounds.Top)
$graphics = [Drawing.Graphics]::FromImage($bitmap)
try {
    $dc = $graphics.GetHdc()
    try { $printed = [WorkspaceFrame]::PrintWindow($handle, $dc, 2) }
    finally { $graphics.ReleaseHdc($dc) }
    if (!$printed) { throw 'Could not capture the native window.' }
    $bitmap.Save($OutputFile, [Drawing.Imaging.ImageFormat]::Png)
    if ([Environment]::OSVersion.Version.Build -ge 22000) {
        $y = [int](($client.Y - $bounds.Top) / 2)
        if ($y -lt 2) { throw 'The native caption has no visible height.' }
        $color = $bitmap.GetPixel([int]($bitmap.Width / 2), $y)
        $caption = '{0},{1},{2}' -f $color.R, $color.G, $color.B
        if ($caption -ne $NavigationColor) { throw "Native caption RGB $caption, navigation RGB $NavigationColor." }
        Write-Output "Native caption and navigation both render RGB $caption."
    }
} finally {
    $graphics.Dispose()
    $bitmap.Dispose()
}
