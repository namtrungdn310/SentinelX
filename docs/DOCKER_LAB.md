# SentinelX — Docker Compose Lab (Level 1)

Tài liệu tham chiếu chính xác cho `compose.yaml` và 6 Dockerfile trong `deploy/docker/`.

---

## 1. Topo mạng & địa chỉ IP tĩnh

| Mạng Docker | Subnet | Vai trò |
|---|---|---|
| `sentinelx_public` | `172.28.1.0/24` | DMZ / client / attacker bên ngoài |
| `sentinelx_internal` | `172.28.2.0/24` | Mạng nội bộ giữa Controller, DB, LB và các backend |

| Service | Container | Dockerfile | IP Internal | IP Public | Host Port |
|---|---|---|---|---|---|
| `postgres_db` | `sentinelx_postgres` | `postgres:16-alpine` | `172.28.2.10` | — | — |
| `sentinelx_controller` | `sentinelx_controller` | `deploy/docker/Dockerfile.controller` | `172.28.2.20` | bridge | `8000` |
| `sentinelx_dashboard` | `sentinelx_dashboard` | `deploy/docker/Dockerfile.dashboard` (Nginx) | bridge | bridge | `5174` |
| `sentinelx_lb` | `sentinelx_lb` | `deploy/docker/Dockerfile.lb` | `172.28.2.25` | `172.28.1.100` | `8080` |
| `backend01` | `sentinelx_backend01` | `deploy/docker/Dockerfile.backend` | `172.28.2.31` | — | — |
| `backend02` | `sentinelx_backend02` | `deploy/docker/Dockerfile.backend` | `172.28.2.32` | — | — |
| `agent01` | `sentinelx_agent01` | `deploy/docker/Dockerfile.agent` | `service:backend01` | — | — |
| `agent02` | `sentinelx_agent02` | `deploy/docker/Dockerfile.agent` | `service:backend02` | — | — |
| `traffic_sim` | `sentinelx_attacker` | `deploy/docker/Dockerfile.attacker` | `172.28.2.200` | `172.28.1.200` | — |

> `agent01` và `agent02` dùng `network_mode: service:backend01` / `service:backend02` để bắt gói tin và áp rule `nftables` trực tiếp trên đúng network namespace của backend. Agent chạy non-root UID `10001` qua `setpriv`, chỉ giữ `NET_RAW` + `NET_ADMIN`.

---

## 2. Ba profile Docker Compose

```bash
# Profile core: PostgreSQL + Controller + Dashboard (:5174)
docker compose --profile core up -d --build

# Profile lab: core + Load Balancer (:8080) + backend01/02 + agent01/02 (auto-bootstrap)
docker compose --profile lab up -d --build

# Profile attack: lab + traffic_sim (container chạy kịch bản kiểm thử)
docker compose --profile attack up -d --build

# Reset toàn bộ container + volume
bash scripts/lab_reset.sh      # Linux / Git Bash
./scripts/lab_reset.ps1        # PowerShell
```

Biến môi trường tùy chọn (trong `.env` hoặc shell):
- `SENTINELX_LAB_EXECUTOR`: `nftables` (mặc định) hoặc `simulated` (nếu kernel host không hỗ trợ `nf_tables`).
- `SENTINELX_LAB_CAPTURE`: `true` (mặc định) hoặc `false`.
- `SENTINELX_LAB_NET_IFACE`: `eth0` (mặc định).
- `SENTINELX_DASHBOARD_PORT`: `5174` (mặc định).

---

## 3. Lệnh kiểm thử nhanh trong Level 1 Lab

```bash
# Kiểm tra sức khỏe toàn bộ stack
docker compose --profile lab ps
curl http://localhost:8000/api/v1/system/health
curl http://localhost:8000/api/v1/system/ready
curl http://localhost:8080/lb/status

# Kiểm tra Round Robin qua Load Balancer
for i in 1 2 3 4; do curl -s http://localhost:8080/; echo; done

# Xem rule nftables thực tế trên backend01 (agent01 chung network namespace)
docker exec sentinelx_agent01 nft list table inet sentinelx

# Tạo traffic / tấn công từ container attacker
docker exec sentinelx_attacker python attack_scenarios.py syn-flood --target 172.28.2.31 --port 8080 --duration 12
docker exec sentinelx_attacker python attack_scenarios.py port-scan --target 172.28.2.31 --start-port 8000 --end-port 8060
docker exec sentinelx_attacker python attack_scenarios.py udp-flood --target 172.28.2.31 --port 9999 --duration 10
docker exec sentinelx_attacker python attack_scenarios.py cpu-stress --target http://172.28.2.31:8080 --duration 20
docker exec sentinelx_attacker python attack_scenarios.py memory-stress --target http://172.28.2.31:8080 --mb 256
```

> `nftables` chặn IP thật trong namespace của container khi bật đúng capability.
> Từ readiness `0012`, `RESTART_SERVICE`, `CLEAR_OS_CACHE`, `ADAPTIVE` không được
> quảng bá/dispatch; Controller từ chối lệnh mới. Linux VM chạy unit Agent non-root
> cũng không tự có quyền systemctl/drop_caches. CPU/RAM/disk dùng alert-only, không
> coi simulated hoặc ONLINE là bằng chứng đã khôi phục tài nguyên thật.
