@echo off
setlocal
set "SENTINELX_LB=http://100.70.224.24:8080"
powershell.exe -NoProfile -Command "Set-Variable ErrorActionPreference Stop; $lb = $env:SENTINELX_LB; Invoke-RestMethod -TimeoutSec 10 -Method Post -Uri ($lb + '/reports/orders/export') | Format-List"
if errorlevel 1 (echo Check Tailscale and dashboard before retrying. & pause & exit /b 1)
echo Check the node on the dashboard. Auto-recovery may stop this job early. Maximum runtime: 30 seconds.
pause