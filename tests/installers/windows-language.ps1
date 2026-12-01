param(
    [Parameter(Mandatory)][string]$BundleDirectory,
    [Parameter(Mandatory)][string]$Version
)

$ErrorActionPreference = 'Stop'
$workspace = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$settings = Get-Content -Raw (Join-Path $workspace 'src-tauri/tauri.conf.json') | ConvertFrom-Json
$publisher = if ($settings.bundle.publisher) { $settings.bundle.publisher } else { $settings.identifier.Split('.')[1] }
$product = $settings.productName
$languageKey = "HKCU:\Software\$publisher\$product"
$uninstallKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$product"
$languageName = 'Installer Language'
$webViewPolicy = 'HKLM:\SOFTWARE\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments'
$fixture = Join-Path $env:RUNNER_TEMP ('nolora-installer-' + [guid]::NewGuid())
$installDirectory = Join-Path $fixture 'install'
$installer = Join-Path $BundleDirectory "nsis/Nolora_${Version}_x64-setup.exe"
$compiler = Join-Path $env:LOCALAPPDATA 'tauri/NSIS/makensis.exe'
$hook = Join-Path $workspace ('src-tauri/' + $settings.bundle.windows.nsis.installerHooks)

function Invoke-TestExecutable([string]$Path, [string[]]$Arguments) {
    $process = Start-Process -FilePath $Path -ArgumentList $Arguments -PassThru
    if (!$process.WaitForExit(120000)) {
        $process.Kill()
        throw "Timed out running $Path"
    }
    if ($process.ExitCode -ne 0) { throw "$Path returned $($process.ExitCode)" }
}

function Test-InstalledUpdater([string]$App, [string]$Installer) {
    $env:NOLORA_SMOKE_APP = $App
    $env:FROM_VERSION = $Version
    $env:INSTALLER = $Installer
    & node (Join-Path $workspace 'scripts/windows-updater-smoke.mjs') --check-install
    if ($LASTEXITCODE -ne 0) { throw "$Installer installed updater probe failed" }
}

function Get-MsiProperty($Database, [string]$Name) {
    $binding = [System.Reflection.BindingFlags]
    $sql = "SELECT ``Value`` FROM ``Property`` WHERE ``Property`` = '$Name'"
    $view = $Database.GetType().InvokeMember('OpenView', $binding::InvokeMethod, $null, $Database, @($sql))
    try {
        $null = $view.GetType().InvokeMember('Execute', $binding::InvokeMethod, $null, $view, @())
        $record = $view.GetType().InvokeMember('Fetch', $binding::InvokeMethod, $null, $view, @())
        if (!$record) { throw "MSI is missing property $Name" }
        return $record.GetType().InvokeMember('StringData', $binding::GetProperty, $null, $record, @(1))
    } finally {
        $null = $view.GetType().InvokeMember('Close', $binding::InvokeMethod, $null, $view, @())
    }
}

if (!$env:RUNNER_TEMP) { throw 'This installer smoke requires an isolated Windows runner.' }
if ((Test-Path $languageKey) -or (Test-Path $uninstallKey)) {
    throw 'Refusing to overwrite an existing installation or installer preferences.'
}
if (Get-ItemPropertyValue -LiteralPath $webViewPolicy -Name 'Nolora.exe' -ErrorAction SilentlyContinue) {
    throw 'Refusing to overwrite an existing Nolora WebView2 policy.'
}
if (!(Test-Path -LiteralPath $installer -PathType Leaf)) { throw "Missing candidate $installer" }
if (!(Test-Path -LiteralPath $compiler -PathType Leaf)) { throw "Missing Tauri NSIS compiler $compiler" }
$null = New-Item -ItemType Directory -Path $fixture
try {
    # The installed app can relaunch through Explorer outside the test process environment.
    if (!(Test-Path $webViewPolicy)) { $null = New-Item $webViewPolicy -Force }
    $null = New-ItemProperty -LiteralPath $webViewPolicy -Name 'Nolora.exe' -Value '--remote-debugging-port=39148' -PropertyType String
    $probe = Join-Path $fixture 'test-language.exe'
    & $compiler -WX "-DNOLORA_HOOK=$hook" "-DPROBE_EXE=$probe" (Join-Path $PSScriptRoot 'windows-language.nsi')
    if ($LASTEXITCODE -ne 0) { throw "NSIS language probe did not compile ($LASTEXITCODE)" }
    Invoke-TestExecutable $probe @('/S')
    Write-Host 'Production language selection passed for simulated English, Simplified Chinese, Singapore Chinese, unsupported UI language and prior choices.'

    Add-Type @'
using System.Runtime.InteropServices;
public static class NoloraWindowsUi {
    [DllImport("kernel32.dll")] public static extern ushort GetUserDefaultUILanguage();
    [DllImport("user32.dll")] public static extern System.IntPtr GetMenu(System.IntPtr window);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] public static extern int GetWindowStyle(System.IntPtr window, int index);
}
'@
    $userUiLanguage = [NoloraWindowsUi]::GetUserDefaultUILanguage()
    $expected = if (($userUiLanguage -band 0x03ff) -eq 4) { '2052' } else { '1033' }
    $previous = if ($expected -eq '2052') { '1033' } else { '2052' }
    $null = New-Item -Path $languageKey -Force
    $null = New-ItemProperty -Path $languageKey -Name $languageName -Value $previous

    Invoke-TestExecutable $installer @('/S', '/NS', "/D=$installDirectory")
    $app = Join-Path $installDirectory 'Nolora.exe'
    $current = Get-ItemPropertyValue -Path $languageKey -Name $languageName
    if ($current -ne $expected) {
        throw "Windows UI langid $userUiLanguage expected $expected, but fresh setup retained $current"
    }
    if ((Get-Item -LiteralPath $app).VersionInfo.ProductVersion -ne $Version) {
        throw "Silent setup did not install Nolora $Version"
    }

    # Use the same passive restart flags as the in-app updater.
    Set-ItemProperty -Path $languageKey -Name $languageName -Value $previous
    Invoke-TestExecutable $installer @('/P', '/UPDATE', '/R', '/NS', '/ARGS')
    if ((Get-ItemPropertyValue -Path $languageKey -Name $languageName) -ne $previous) {
        throw 'Passive update changed the existing installer language'
    }
    if ((Get-Item -LiteralPath $app).VersionInfo.ProductVersion -ne $Version) {
        throw 'Passive update did not preserve the install location and app version'
    }
    $deadline = [DateTime]::UtcNow.AddSeconds(30)
    do {
        $windowProcess = Get-Process -Name Nolora -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $app } | Select-Object -First 1
        if ($windowProcess) { break }
        Start-Sleep -Milliseconds 150
    } while ([DateTime]::UtcNow -lt $deadline)
    if (!$windowProcess) { throw 'The passive update did not restart the installed Nolora app' }
    try {
        $deadline = [DateTime]::UtcNow.AddSeconds(30)
        do {
            $windowProcess.Refresh()
            if ($windowProcess.HasExited) { throw 'Nolora exited before opening its window' }
            $window = $windowProcess.MainWindowHandle
            if ($window -ne [IntPtr]::Zero) { break }
            Start-Sleep -Milliseconds 150
        } while ([DateTime]::UtcNow -lt $deadline)
        if ($window -eq [IntPtr]::Zero) { throw 'Nolora did not open its native window' }
        # WS_OVERLAPPEDWINDOW includes the caption, sizing frame, system menu and min/max buttons.
        if (([NoloraWindowsUi]::GetWindowStyle($window, -16) -band 0x00CF0000) -ne 0x00CF0000 -or
            [NoloraWindowsUi]::GetMenu($window) -ne [IntPtr]::Zero) {
            throw 'The Windows frame must retain native window controls without an application menu row'
        }
        Write-Host 'The installed Windows app opened with a native resizable frame and no separate menu row.'
    } finally {
        if (!$windowProcess.HasExited) {
            $null = $windowProcess.CloseMainWindow()
            if (!$windowProcess.WaitForExit(10000)) { $windowProcess.Kill(); $windowProcess.WaitForExit() }
        }
    }

    Write-Host "Candidate NSIS fresh install chose $expected for Windows UI langid $userUiLanguage. Passive update retained $previous."
    Test-InstalledUpdater $app 'nsis'
    $uninstaller = Join-Path $installDirectory 'uninstall.exe'
    Invoke-TestExecutable $uninstaller @('/S', "_?=$installDirectory")
    if (Test-Path $languageKey) { Remove-Item -LiteralPath $languageKey -Recurse -Force }

    $msiInstaller = New-Object -ComObject WindowsInstaller.Installer
    foreach ($language in @{ 'en-US' = '1033'; 'zh-CN' = '2052' }.GetEnumerator()) {
        $msi = (Resolve-Path (Join-Path $BundleDirectory "msi/Nolora_${Version}_x64_$($language.Key).msi")).Path
        $database = $msiInstaller.GetType().InvokeMember('OpenDatabase', 'InvokeMethod', $null, $msiInstaller, @($msi, 0))
        $actualLanguage = Get-MsiProperty $database 'ProductLanguage'
        $actualUpgradeCode = Get-MsiProperty $database 'UpgradeCode'
        $productCode = Get-MsiProperty $database 'ProductCode'
        if (($actualLanguage -ne $language.Value) -or ([guid]$actualUpgradeCode -ne [guid]$settings.bundle.windows.wix.upgradeCode)) {
            throw "$($language.Key) MSI has unexpected language or upgrade code"
        }
        Write-Host "$($language.Key) MSI retained its ProductLanguage and upgrade code."
        $msiFolder = Join-Path $fixture $language.Key
        Invoke-TestExecutable msiexec.exe @('/i', ('"{0}"' -f $msi), '/qn', '/norestart', ('INSTALLDIR="{0}"' -f $msiFolder))
        try {
            $location = $msiInstaller.GetType().InvokeMember('ProductInfo', 'GetProperty', $null, $msiInstaller, @($productCode, 'InstallLocation'))
            $installed = Join-Path $location 'Nolora.exe'
            if ((Get-Item -LiteralPath $installed).VersionInfo.ProductVersion -ne $Version) {
                throw "$($language.Key) MSI registered an unexpected binary"
            }
            Test-InstalledUpdater $installed $language.Key
        } finally {
            Invoke-TestExecutable msiexec.exe @('/x', ('"{0}"' -f $msi), '/qn', '/norestart')
        }
    }
} finally {
    if (Test-Path $webViewPolicy) {
        Remove-ItemProperty -LiteralPath $webViewPolicy -Name 'Nolora.exe' -ErrorAction SilentlyContinue
    }
    $uninstaller = Join-Path $installDirectory 'uninstall.exe'
    if ((Test-Path -LiteralPath $uninstaller -PathType Leaf) -and (Test-Path $uninstallKey)) {
        Invoke-TestExecutable $uninstaller @('/S', "_?=$installDirectory")
    }
    if (Test-Path $languageKey) { Remove-Item -LiteralPath $languageKey -Recurse -Force }
    Remove-Item -LiteralPath $fixture -Recurse -Force
}
