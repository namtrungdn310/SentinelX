#!/usr/bin/env bash
# ==============================================================================
# SentinelX Lab — Environment Reset Script
# Stops all profiled containers and resets lab volumes cleanly.
# ==============================================================================

set -euo pipefail

echo "[*] Tearing down Docker Compose lab services across all profiles..."
docker compose --profile core --profile lab --profile attack down -v --remove-orphans

echo "[+] SentinelX Lab has been completely reset to a clean state."
