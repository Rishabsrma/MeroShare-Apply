param(
  [string]$Time = "10:30"
)

$root = Split-Path -Parent $PSScriptRoot
$node = (Get-Command node -ErrorAction Stop).Source

$action = New-ScheduledTaskAction -Execute $node `
  -Argument "--disable-warning=ExperimentalWarning src/index.ts apply" `
  -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -Daily -At $Time
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries -RunOnlyIfNetworkAvailable

Register-ScheduledTask -TaskName "MeroShare Auto Apply" -Action $action -Trigger $trigger `
  -Settings $settings -Description "Applies for open IPOs on MeroShare" -Force | Out-Null

Write-Host "Scheduled MeroShare Auto Apply daily at $Time"
