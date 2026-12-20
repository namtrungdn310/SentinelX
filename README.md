# SentinelX

Nền tảng quản trị, giám sát, phát hiện bất thường và tự động bảo vệ hạ tầng **Linux server / backend** tập trung theo mô hình đa máy chủ (Multi-Host).

> **Trạng thái hiện tại**: Đã hoàn thiện toàn bộ **Foundation (F0–F14)** và **Core (M1–M8)**, **Core Reliability Hardening** (`0010`), **Dynamic Per-Project LB Control Plane** (`0011` / ADR-0007), **Dashboard SPA 10 màn hình**, và **Self-Service Agent Bundle**. Đang ở giai đoạn **QA mức 1 (Docker Compose)** trước khi chuyển sang **demo mức 2 (Multi-Host LAN / Tailscale)**.

---

## 1. Thành phần & Công nghệ đã khóa

| Thành phần | Công nghệ | Vai trò |
|---|---|---|
| Core Language & Env | **Python 3.12 + `uv`** | Quản lý dependency/lockfile thống nhất (`uv.lock`) |
| Controller | **FastAPI + asyncio** (Modular Monolith) | REST API (`/api/v1`), WebSocket (`/api/v1/ws`), detection/policy/defense/recovery pipeline, LB control plane |
| Database | **PostgreSQL 16** (SQLAlchemy 2.x async, `asyncpg`, Alembic) | Lưu trữ duy nhất của Controller (head: `0011_lb_control_plane`, 14 bảng) |
| Agent Daemon | **Python Linux service** (`psutil`, `scapy`/`libpcap`, `nftables`) | Thu thập tài nguyên & đặc trưng mạng tổng hợp (không lưu raw PCAP), nhận lệnh & thực thi `nftables`/recovery |
| Load Balancer | **Python + `aiohttp` HTTP Reverse Proxy** | Round Robin / Least In-Flight, active `/health` check, hot-sync từ Controller qua `/lb/admin/*` |
| Dashboard | **React 19 + Vite 8 + TypeScript 6** (Nginx proxy trong Docker) | SPA quản trị realtime 10 trang (`#projects`, `#overview`, `#hosts`, `#load-balancer`, `#metrics`, `#events`, `#incidents`, `#defense`, `#policies`, `#settings`) |
| Quality Gate | **Ruff + mypy (strict) + pytest + oxlint + Vite build** | Kiểm định backend, scripts, deploy, lab và frontend |

---

## 2. Khởi chạy nhanh (Level 1 — Docker Compose Lab)

```bash
# 1. Core (PostgreSQL + Controller + Dashboard)
docker compose --profile core up -d --build

# 2. Full Lab (+ Load Balancer + 2 Backend Nodes + 2 Real Agents)
docker compose --profile lab up -d --build

# 3. Attack Simulator (thêm container traffic_sim)
docker compose --profile attack up -d --build

# Reset sạch toàn bộ container & volume (Bash / PowerShell)
bash scripts/lab_reset.sh
./scripts/lab_reset.ps1
```

### Cổng mặc định & Tài khoản demo

| Dịch vụ | URL / Port | Ghi chú |
|---|---|---|
| Dashboard Web UI | `http://localhost:5174` | Đăng nhập demo: `admin@sentinelx.com` / `P@ssw0rd` (client-side SPA gate) |
| Controller API | `http://localhost:8000` | Health: `/api/v1/system/health` · Ready: `/api/v1/system/ready` · OpenAPI: `/docs` |
| Load Balancer | `http://localhost:8080` | Proxy đến `backend01` / `backend02` · Status: `/lb/status` |
| PostgreSQL | `172.28.2.10:5432` (mạng nội bộ) | User/DB: `sentinelx` (xem `.env.example`) |

---

## 3. Cấu trúc repository

```text
sentinelx/
├── configs/                # YAML cấu hình mẫu (controller.yaml, agent.example.yaml)
├── dashboard/              # React + Vite + TypeScript SPA (10 views + scripts/check-ui.mjs)
├── deploy/
│   ├── agent/              # Trình cài systemd Linux (manage.py, service template)
│   ├── core/               # Compose & Dockerfile QA cô lập cho tests/e2e/
│   ├── docker/             # 6 Dockerfile + nginx.dashboard.conf + bootstrap_agent.py
│   └── multihost/          # Template env cho triển khai đa máy (Level 2)
├── docs/                   # Tài liệu kỹ thuật tập trung + docs/adr/ (0001–0007)
├── lab/                    # Mock backend (app.py) & kịch bản tấn công (attack_scenarios.py)
├── migrations/             # Alembic migrations (0001 -> 0011_lb_control_plane)
├── scripts/                # build_agent_bundle.py, lab_reset.{sh,ps1}, test_agent_systemd.py
├── src/
│   ├── sentinelx_common/   # Wire contracts, enums, YAML loader, logging, ensure_utc
│   ├── sentinelx_controller/ # Modular monolith (9 modules + API v1 + DB/WS infra)
│   ├── sentinelx_agent/    # Daemon, collectors, network capture, validator, executors
│   └── sentinelx_lb/       # aiohttp reverse proxy, pool, balancer, health checker, admin API
├── tests/                  # Unit, integration, và opt-in e2e live suites
├── compose.yaml            # Docker Compose Level-1 (profiles: core, lab, attack)
└── Makefile                # Lệnh dev/check/docker tiện dụng
```

---

## 4. Hệ thống tài liệu

| Tài liệu | Nội dung chính |
|---|---|
| [AGENTS.md](AGENTS.md) | Quy tắc coding, ranh giới kiến trúc và quality gate cho AI/dev |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Kiến trúc tổng thể, 9 module Controller, pipeline phòng thủ, LB control plane, realtime WS |
| [docs/API_CONTRACTS.md](docs/API_CONTRACTS.md) | Toàn bộ 57 REST endpoints Controller, 6 LB routes, 12 WebSocket events, Command Protocol v2 |
| [docs/DATABASE_SCHEMA.md](docs/DATABASE_SCHEMA.md) | ERD & schema 14 bảng PostgreSQL thực tế (head `0011_lb_control_plane`) |
| [docs/SECURITY_SAFETY.md](docs/SECURITY_SAFETY.md) | Guardrails phòng thủ đa lớp, Linux capabilities, `nftables` ownership, trust boundary |
| [docs/DOCKER_LAB.md](docs/DOCKER_LAB.md) | Kiến trúc mạng/container Level-1 Docker Compose & hướng dẫn kiểm thử thực tế |
| [docs/AGENT_INSTALLATION.md](docs/AGENT_INSTALLATION.md) | Đóng gói, cài đặt & nâng cấp Agent Linux (`systemd`, `CAP_NET_RAW`, `CAP_NET_ADMIN`) |
| [docs/LEVEL2_RUNBOOK.md](docs/LEVEL2_RUNBOOK.md) | Runbook demo mức 2 (2 Laptop + VMware Ubuntu + Tailscale Mesh) |
| [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) | Thiết lập môi trường dev (`uv` + Node), migrations, chuẩn code, testing & git workflow |
| `docs/adr/` | 7 Architecture Decision Records (`0001`–`0007`) |
