param([Parameter(Mandatory)][string]$OutputFile)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class ExplorerBar {
    [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")] public static extern IntPtr FindWindow(string windowClass, string title);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
}
'@
$null = [ExplorerBar]::SetThreadDpiAwarenessContext([IntPtr](-4))
$bar = [ExplorerBar]::FindWindow('Shell_TrayWnd', $null)
$rect = New-Object ExplorerBar+Rect
if ($bar -eq [IntPtr]::Zero -or ![ExplorerBar]::GetWindowRect($bar,[ref]$rect)) { throw 'Explorer taskbar unavailable.' }
$bmp = [Drawing.Bitmap]::new($rect.Right-$rect.Left, $rect.Bottom-$rect.Top)
$gfx = [Drawing.Graphics]::FromImage($bmp)
try {
    $gfx.CopyFromScreen($rect.Left,$rect.Top,0,0,$bmp.Size)
    $bmp.Save($OutputFile,[Drawing.Imaging.ImageFormat]::Png)
} finally { $gfx.Dispose(); $bmp.Dispose() }
$file = Join-Path (Split-Path $OutputFile) 'explorer-taskbar.png'
& (Join-Path $PSScriptRoot 'capture-window.ps1') -OutputFile $file -Window $bar
Add-Type -AssemblyName UIAutomationClient
$tree = [Windows.Automation.AutomationElement]::FromHandle($bar)
$elements = $tree.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition)
$elements | ForEach-Object { if ($_.Current.Name) { Write-Output $_.Current.Name } }
