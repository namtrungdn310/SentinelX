@echo off
setlocal
if not defined SENTINELX_LB set "SENTINELX_LB=http://100.70.224.24:8080"
echo Monitoring live LB routing (45 requests, 1 req/sec).
echo Try Draining or Stopping 1 backend node while this runs, then restore it!
powershell.exe -NoProfile -Command "$lb = $env:SENTINELX_LB; 1..45 | ForEach-Object { $ts = Get-Date -Format 'HH:mm:ss'; try { $r = Invoke-RestMethod -TimeoutSec 3 -Uri ($lb + '/'); Write-Host ('[' + $ts + '] #' + $_ + ' -> ' + $r.node_name) -ForegroundColor Green } catch { Write-Host ('[' + $ts + '] #' + $_ + ' -> FAILED: ' + $_.Exception.Message) -ForegroundColor Red }; Start-Sleep -Seconds 1 }"
pause
