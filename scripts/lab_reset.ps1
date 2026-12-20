# ==============================================================================
# SentinelX Lab — Environment Reset Script (PowerShell for Windows)
# ==============================================================================

Write-Host "[*] Tearing down Docker Compose lab services across all profiles..." -ForegroundColor Yellow
docker compose --profile core --profile lab --profile attack down -v --remove-orphans

Write-Host "[+] SentinelX Lab has been completely reset to a clean state." -ForegroundColor Green
