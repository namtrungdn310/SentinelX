@echo off
setlocal
set "SENTINELX_LB=http://100.70.224.24:8080"
powershell.exe -NoProfile -Command "Set-Variable ErrorActionPreference Stop; $lb = $env:SENTINELX_LB; 1..3000 | ForEach-Object { Invoke-RestMethod -TimeoutSec 8 -Uri ($lb + '/') } | Format-Table node_name,client_ip,peer_ip"
if errorlevel 1 (echo Check Tailscale and dashboard before retrying. & pause & exit /b 1)
echo LB requests completed. Check the distribution on the dashboard.
pause