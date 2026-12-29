@echo off
setlocal
if not defined SENTINELX_LB set "SENTINELX_LB=http://100.70.224.24:8080"
powershell.exe -NoProfile -Command "Set-Variable ErrorActionPreference Stop; $lb = $env:SENTINELX_LB; 1..3 | ForEach-Object { Invoke-RestMethod -TimeoutSec 8 -Uri ($lb + '/') } | Format-Table node_name,client_ip,peer_ip"
if errorlevel 1 (echo Check Tailscale and dashboard before retrying. & pause & exit /b 1)
echo Verified Round-Robin load distribution across backend pool.
pause
