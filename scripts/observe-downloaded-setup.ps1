$ErrorActionPreference = 'Stop'
$package = Join-Path $env:RUNNER_TEMP 'Nolora_0.1.6_x64-setup.exe'
$folder = Join-Path $env:RUNNER_TEMP 'DownloadedSetup'
$app = Join-Path $folder 'Nolora.exe'
Write-Host "Windows Authenticode status: $((Get-AuthenticodeSignature $package).Status)"
Get-Content $package -Stream Zone.Identifier -ErrorAction SilentlyContinue | Select-String '^ZoneId='
$job = Start-Job -ArgumentList $package,$folder -ScriptBlock {
    param($package,$folder)
    $process = Start-Process -FilePath $package -ArgumentList '/S', "/D=$folder" -PassThru
    Write-Output "Shell launched installer process $($process.Id)."
    if ($process.WaitForExit(40000)) { Write-Output "Installer returned $($process.ExitCode)." }
}
for ($i=0; $i -lt 20; $i++) {
    if (Test-Path -LiteralPath $app) { break }
    if ($job.State -eq 'Completed') { break }
    Start-Sleep -Seconds 1
}
if (Test-Path -LiteralPath $app) {
    Write-Host "Installed browser download version $((Get-Item $app).VersionInfo.ProductVersion)."
} else {
    Add-Type -AssemblyName UIAutomationClient
    $root = [Windows.Automation.AutomationElement]::RootElement
    foreach ($window in $root.FindAll([Windows.Automation.TreeScope]::Children,[Windows.Automation.Condition]::TrueCondition)) {
        $process = Get-Process -Id $window.Current.ProcessId -ErrorAction SilentlyContinue
        Write-Host "Visible window: $($process.ProcessName) $($window.Current.ClassName) $($window.Current.Name)"
        if ($process.ProcessName -match 'smart|explorer|openwith|consent|security|setup|powershell') {
            $children = $window.FindAll([Windows.Automation.TreeScope]::Children,[Windows.Automation.Condition]::TrueCondition)
            $children | ForEach-Object { Write-Host "Window content: $($_.Current.Name)" }
        }
    }
    Get-Process | Where-Object { $_.ProcessName -match 'Nolora|smartscreen|consent' } | Select-Object ProcessName,Id,MainWindowTitle
}
Receive-Job $job
Stop-Job $job
Remove-Job $job
