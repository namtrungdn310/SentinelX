@echo off
setlocal
if not defined SENTINELX_TARGET_VM_IP set "SENTINELX_TARGET_VM_IP=100.x.y.z"
if "%SENTINELX_TARGET_VM_IP%"=="100.x.y.z" set /p SENTINELX_TARGET_VM_IP="Enter Target VM Tailscale IP (e.g. 100.x.y.z): "
echo Launching controlled UDP Flood (2500 packets) against %SENTINELX_TARGET_VM_IP%:9999...
powershell.exe -NoProfile -Command "$ip = $env:SENTINELX_TARGET_VM_IP; $u = New-Object System.Net.Sockets.UdpClient; $b = [Text.Encoding]::ASCII.GetBytes('SENTINELX-UDP-FLOOD-DEMO'); 1..2500 | ForEach-Object { [void]$u.Send($b, $b.Length, $ip, 9999) }; $u.Close(); Write-Host 'Sent 2500 UDP packets successfully.'"
echo Check Dashboard for UDP_FLOOD (CRITICAL) incident and automatic firewall block!
pause
