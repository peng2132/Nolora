$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or !(Test-Path -LiteralPath $env:VISUAL_SHORTCUT)) {
    throw 'This test requires the installed Start shortcut on a disposable Windows runner.'
}
$out = Join-Path $env:RUNNER_TEMP 'native-view'
New-Item -Path $out -ItemType Directory -Force | Out-Null
$shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($env:VISUAL_SHORTCUT)
Write-Output "Shortcut icon: $($shortcut.IconLocation); target: $($shortcut.TargetPath)"
Start-Process -FilePath $env:VISUAL_SHORTCUT
for ($i=0; $i -lt 120; $i++) {
    $app = Get-Process -Name Nolora -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero } | Select-Object -First 1
    if ($app) { break }
    Start-Sleep -Milliseconds 250
}
if (!$app) { throw 'The Start shortcut did not open the desktop window.' }
Start-Sleep -Seconds 9
$app.Refresh()
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class WindowIcons {
    [DllImport("user32.dll")] public static extern IntPtr SendMessageTimeout(IntPtr wnd, uint msg, IntPtr param, IntPtr unused, uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll", EntryPoint="GetClassLongPtrW")] public static extern IntPtr GetClassIcon(IntPtr window, int index);
}
'@
$checks = @{}
foreach ($size in 0,1,2) {
    $icon = [IntPtr]::Zero
    $null = [WindowIcons]::SendMessageTimeout($app.MainWindowHandle, 0x7f, [IntPtr]$size, [IntPtr]::Zero, 2, 2000, [ref]$icon)
    $checks["window-$size"] = $icon
}
$checks['class-large'] = [WindowIcons]::GetClassIcon($app.MainWindowHandle,-14)
$checks['class-small'] = [WindowIcons]::GetClassIcon($app.MainWindowHandle,-34)
foreach ($item in $checks.GetEnumerator()) {
    Write-Output "$($item.Key) icon present: $($item.Value -ne [IntPtr]::Zero)"
    if ($item.Value -ne [IntPtr]::Zero) {
        $bitmap = [Drawing.Icon]::FromHandle($item.Value).ToBitmap()
        try { $bitmap.Save((Join-Path $out ($item.Key+'.png')),[Drawing.Imaging.ImageFormat]::Png) }
        finally { $bitmap.Dispose() }
    }
}
& "$PSScriptRoot/capture-taskbar.ps1" -OutputFile (Join-Path $out 'taskbar.png') | Tee-Object -FilePath (Join-Path $out 'taskbar-buttons.txt')
& "$PSScriptRoot/windows-shell-icons.ps1" -App $env:VISUAL_APP -OutputFile (Join-Path $out 'shell-icons.png')
