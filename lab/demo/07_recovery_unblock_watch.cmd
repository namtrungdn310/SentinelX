@echo off
setlocal
if not defined SENTINELX_TARGET_VM_IP set "SENTINELX_TARGET_VM_IP=100.x.y.z"
if "%SENTINELX_TARGET_VM_IP%"=="100.x.y.z" set /p SENTINELX_TARGET_VM_IP="Enter Target VM Tailscale IP (e.g. 100.x.y.z): "
echo Watching connectivity to http://%SENTINELX_TARGET_VM_IP%:8080/health (Waiting for TTL expiry or Manual Unblock on Dashboard)...
powershell.exe -NoProfile -Command "$ip = $env:SENTINELX_TARGET_VM_IP; 1..30 | ForEach-Object { $ts = Get-Date -Format 'HH:mm:ss'; try { $r = Invoke-RestMethod -TimeoutSec 2 -Uri ('http://' + $ip + ':8080/health'); Write-Host ('[' + $ts + '] RECOVERED -> HTTP 200 (' + $r.node + ': ' + $r.status + ')') -ForegroundColor Green } catch { Write-Host ('[' + $ts + '] BLOCKED BY FIREWALL (Timeout/Dropped)') -ForegroundColor Red }; Start-Sleep -Seconds 3 }"
pause
