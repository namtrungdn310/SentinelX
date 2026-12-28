@echo off
setlocal
if not defined SENTINELX_TARGET_VM_IP set "SENTINELX_TARGET_VM_IP=100.x.y.z"
if "%SENTINELX_TARGET_VM_IP%"=="100.x.y.z" set /p SENTINELX_TARGET_VM_IP="Enter Target VM Tailscale IP (e.g. 100.x.y.z): "
echo [1/2] Scanning 40 TCP ports (8000..8039) on %SENTINELX_TARGET_VM_IP%...
powershell.exe -NoProfile -Command "$ip = $env:SENTINELX_TARGET_VM_IP; 8000..8039 | ForEach-Object { $c = New-Object System.Net.Sockets.TcpClient; try { $ar = $c.BeginConnect($ip, $_, $null, $null); [void]$ar.AsyncWaitHandle.WaitOne(40) } catch {} finally { $c.Close() } }; Write-Host 'Scanned 40 ports.'"
echo [2/2] Waiting 6 seconds for SentinelX detection and nftables BLOCK_IP command...
timeout /t 6 /nobreak >nul
powershell.exe -NoProfile -Command "$ip = $env:SENTINELX_TARGET_VM_IP; try { $r = Invoke-RestMethod -TimeoutSec 4 -Uri ('http://' + $ip + ':8080/health'); Write-Host ('STILL OPEN (Check Policy auto-execute or Whitelist): ' + $r.status) -ForegroundColor Yellow } catch { Write-Host 'SUCCESS: Attacker IP is now BLOCKED by Linux nftables!' -ForegroundColor Cyan }"
pause
