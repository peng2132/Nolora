param([ValidateSet('Old','Fixed')][string]$Mode)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$installDir = Join-Path $env:RUNNER_TEMP NoloraQAInstall
$installerType = $env:TEST_INSTALLER
$stateDir = Join-Path $env:RUNNER_TEMP NoloraQASmoke

function PackageName([string]$version) {
    if ($installerType -eq 'nsis') { return "Nolora_${version}_x64-setup.exe" }
    return "Nolora_${version}_x64_${installerType}.msi"
}

function DownloadPackage([string]$version) {
    $name = PackageName $version
    $base = "https://github.com/peng2132/Nolora/releases/download/v$version"
    $file = Join-Path $env:RUNNER_TEMP $name
    $sum = Join-Path $env:RUNNER_TEMP "SHA256SUMS-$version.txt"
    Invoke-WebRequest "$base/$name" -OutFile $file
    Invoke-WebRequest "$base/SHA256SUMS.txt" -OutFile $sum
    $expected = (Get-Content $sum | Where-Object { $_ -match ('\s+\*?(?:\./)?' + [regex]::Escape($name) + '$') }) -split '\s+' | Select-Object -First 1
    if ((Get-FileHash -Algorithm SHA256 $file).Hash -ne $expected) { throw "Checksum differs for $name" }
    return $file
}

function InstallPackage([string]$installer) {
    $log = Join-Path $env:RUNNER_TEMP ("msi-" + [IO.Path]::GetFileNameWithoutExtension($installer) + ".log")
    if ($installerType -eq 'nsis') {
        $result = Start-Process $installer -ArgumentList '/S', "/D=$installDir" -Wait -PassThru
    } else {
        $result = Start-Process msiexec.exe -ArgumentList '/i', ('"{0}"' -f $installer), '/qn', '/norestart', ('INSTALLDIR="{0}"' -f $installDir), '/l*v', ('"{0}"' -f $log) -Wait -PassThru
    }
    if ($result.ExitCode -notin @(0,3010)) {
        if (Test-Path $log) { Get-Content $log -Tail 90 | Write-Host }
        throw "Installer exit code $($result.ExitCode)"
    }
    $candidates = @(
        (Join-Path $installDir 'Nolora.exe'),
        (Join-Path $env:ProgramFiles 'Nolora/Nolora.exe'),
        (Join-Path $env:LOCALAPPDATA 'Nolora/Nolora.exe')
    )
    $app = $candidates | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
    if (!$app) { throw "Nolora executable was not found after installing $installer" }
    return $app
}

if ($Mode -eq 'Old') {
    $app = InstallPackage (DownloadPackage '0.1.2')
} elseif ($env:TEST_SOURCE -eq 'source') {
    $app = Join-Path $env:CARGO_TARGET_DIR 'debug/nolora.exe'
} elseif ($env:TEST_SOURCE -eq 'verified') {
    $name = PackageName $env:TEST_VERSION
    $candidateDir = Join-Path $env:RUNNER_TEMP candidate
    $file = Get-ChildItem -LiteralPath $candidateDir -File -Recurse -Filter $name | Select-Object -First 1
    if (!$file) { throw "Missing candidate package $name" }
    $app = InstallPackage $file.FullName
} elseif ($env:TEST_SOURCE -eq 'published') {
    $app = InstallPackage (DownloadPackage $env:TEST_VERSION)
} else {
    throw "Unknown package source $env:TEST_SOURCE"
}

$productVersion = (Get-Item -LiteralPath $app).VersionInfo.ProductVersion
if ($Mode -eq 'Old' -and $productVersion -ne '0.1.2') { throw "Expected v0.1.2 but found $productVersion" }
if ($Mode -eq 'Fixed' -and $env:TEST_SOURCE -ne 'source' -and $productVersion -ne $env:TEST_VERSION) {
    throw "Expected v$env:TEST_VERSION but found $productVersion"
}
Write-Host "Testing $Mode using $app ($productVersion)"
node ./scripts/windows-save-smoke.mjs $Mode $app $stateDir
$result = $LASTEXITCODE
if ($result -ne 0) {
    Get-Process Nolora, msedgewebview2 -ErrorAction SilentlyContinue |
        Select-Object ProcessName, Id, SessionId, MainWindowTitle | Format-Table
    Get-ChildItem "${env:ProgramFiles(x86)}/Microsoft/EdgeWebView/Application" | Select-Object -ExpandProperty Name
    exit $result
}
