param([Parameter(Mandatory)][string]$OutputFile, [IntPtr]$Window = [IntPtr]::Zero)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class CaptureNoloraWindow {
    [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll")] public static extern IntPtr GetMenu(IntPtr window);
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr window, IntPtr hdc, uint flags);
}
'@
$null = [CaptureNoloraWindow]::SetProcessDPIAware()
$handle = $Window
if ($handle -eq [IntPtr]::Zero) {
    $windows = @(Get-Process -Name Nolora | Where-Object MainWindowHandle -ne 0)
    if ($windows.Count -ne 1) { throw 'Expected one visible Nolora window on the disposable runner' }
    $handle = $windows[0].MainWindowHandle
    if ([CaptureNoloraWindow]::GetMenu($handle) -ne [IntPtr]::Zero) { throw 'Unexpected native menu row' }
}
$bounds = New-Object CaptureNoloraWindow+Rect
if (![CaptureNoloraWindow]::GetWindowRect($handle, [ref]$bounds)) { throw 'Cannot read the native window rectangle' }
$bitmap = New-Object System.Drawing.Bitmap ($bounds.Right - $bounds.Left), ($bounds.Bottom - $bounds.Top)
$graphics = [Drawing.Graphics]::FromImage($bitmap)
try {
    $dc = $graphics.GetHdc()
    try { $printed = [CaptureNoloraWindow]::PrintWindow($handle, $dc, 2) }
    finally { $graphics.ReleaseHdc($dc) }
    if (!$printed) { throw 'Could not capture the Nolora window' }
    $bitmap.Save($OutputFile, [Drawing.Imaging.ImageFormat]::Png)
} finally {
    $graphics.Dispose()
    $bitmap.Dispose()
}
