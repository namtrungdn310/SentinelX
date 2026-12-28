# Create a portable Windows client for the Level 2 lab. No service or task installation.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ipaddress]$LoadBalancer,
    [string]$OutputDir
)
$ErrorActionPreference = 'Stop'
if (!$OutputDir) {
    $OutputDir = Join-Path (Split-Path -Parent $PSScriptRoot) 'deploy\multihost'
}
$ip = $LoadBalancer.GetAddressBytes()
if ($ip.Length -ne 4 -or $ip[0] -ne 100 -or $ip[1] -lt 64 -or $ip[1] -gt 127) {
    throw 'Use the Tailscale IPv4 address of the Level 2 load balancer.'
}
$folder = Join-Path $OutputDir 'SentinelX-Client'
[void][IO.Directory]::CreateDirectory($folder)
$files = @()
$tasks = [ordered]@{
    '00-LB.cmd' = '1..3 | ForEach-Object { Invoke-RestMethod -TimeoutSec 8 -Uri ($lb + ''/'') } | Format-Table node_name,client_ip,peer_ip'
    '01-CPU-Xuat-bao-cao.cmd' = 'Invoke-RestMethod -TimeoutSec 10 -Method Post -Uri ($lb + ''/reports/orders/export'') | Format-List'
    '02-RAM-Nap-danh-muc.cmd' = 'Invoke-RestMethod -TimeoutSec 10 -Method Post -Uri ($lb + ''/catalog/preload'') | Format-List'
}
foreach ($name in $tasks.Keys) {
    $file = Join-Path $folder $name
    $done = if ($name -eq '00-LB.cmd') {
        'LB requests completed. Check the distribution on the dashboard.'
    } else {
        'Check the node on the dashboard. Each job stops after 30 seconds.'
    }
    $cmd = @"
@echo off
setlocal
set "SENTINELX_LB=http://${LoadBalancer}:8080"
powershell.exe -NoProfile -Command "Set-Variable ErrorActionPreference Stop; `$lb = `$env:SENTINELX_LB; $($tasks[$name])"
if errorlevel 1 (echo Check Tailscale and dashboard before retrying. & pause & exit /b 1)
echo $done
pause
"@
    [IO.File]::WriteAllText($file, ($cmd -replace '\r?\n', "`r`n"), [Text.Encoding]::ASCII)
    $files += $file
}
$zip = Join-Path $OutputDir 'SentinelX-Client.zip'
Compress-Archive -LiteralPath $files -DestinationPath $zip -Force
Write-Output $zip
