@echo off
setlocal
if not defined SENTINELX_LB set "SENTINELX_LB=http://100.70.224.24:8080"
if not defined SENTINELX_RAM_PATH set "SENTINELX_RAM_PATH=/stress/memory?duration=30&mb=512"
powershell.exe -NoProfile -Command "Set-Variable ErrorActionPreference Stop; $u = $env:SENTINELX_LB + $env:SENTINELX_RAM_PATH; Invoke-RestMethod -TimeoutSec 10 -Method Post -Uri $u | Format-List"
if errorlevel 1 (echo Check Tailscale, RAM endpoint path, or available memory cap on VM. & pause & exit /b 1)
echo Check RAM chart and top memory process on the dashboard. Each job stops after 30 seconds.
pause
