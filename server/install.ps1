# Install the Roundtable server for this Windows user: starts at log-on, runs in the background. Idempotent.
#   powershell -ExecutionPolicy Bypass -File install.ps1            install and start (port 7330)
#   powershell -ExecutionPolicy Bypass -File install.ps1 -Remove    stop and remove (your data stays)
param([switch]$Remove)
$ErrorActionPreference = "Stop"
$name = "Roundtable server"
if ($Remove) { Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue; Write-Host "Removed."; exit 0 }
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { Write-Host "Install Node.js 22.18 or newer first: https://nodejs.org"; exit 1 }
$v = [version](& $node -p "process.versions.node")
if ($v -lt [version]"22.18.0") { Write-Host "Node.js $v is too old: 22.18 or newer is needed"; exit 1 }
$main = Join-Path $PSScriptRoot "src\main.ts"
$action = New-ScheduledTaskAction -Execute $node -Argument "`"$main`" serve" -WorkingDirectory $PSScriptRoot
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName $name
Start-Sleep -Seconds 3
Write-Host "Roundtable server is running on port 7330. Allow it through Windows Firewall when asked, for other devices."
Write-Host "Pair the app:  node `"$main`" pair"
