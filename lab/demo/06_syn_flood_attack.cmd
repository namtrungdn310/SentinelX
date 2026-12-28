@echo off
setlocal
if not defined SENTINELX_TARGET_VM_IP set "SENTINELX_TARGET_VM_IP=100.x.y.z"
if "%SENTINELX_TARGET_VM_IP%"=="100.x.y.z" set /p SENTINELX_TARGET_VM_IP="Enter Target VM Tailscale IP (e.g. 100.x.y.z): "
echo Sending 250 rapid TCP SYN attempts to closed port 8081 on %SENTINELX_TARGET_VM_IP%...
powershell.exe -NoProfile -Command "$ip = $env:SENTINELX_TARGET_VM_IP; 1..250 | ForEach-Object { $c = New-Object System.Net.Sockets.TcpClient; try { $ar = $c.BeginConnect($ip, 8081, $null, $null); [void]$ar.AsyncWaitHandle.WaitOne(15) } catch {} finally { $c.Close() } }; Write-Host 'Sent 250 TCP SYN burst attempts.'"
echo Check Dashboard for SYN_FLOOD (CRITICAL) detection event!
pause
