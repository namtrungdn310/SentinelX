# SentinelX — AI Coding Instructions

## 1. Selective Context Routing (Đọc đúng tài liệu theo task)

Luôn đọc `AGENTS.md` trước. Sau đó chỉ đọc đúng file liên quan:

| Phân loại Task | Tài liệu cần đọc |
|---|---|
| **API, Wire Contracts, DTO, Enums, WS** | `docs/API_CONTRACTS.md`, `docs/ARCHITECTURE.md` |
| **Database, ORM, Migrations, Repositories** | `docs/DATABASE_SCHEMA.md`, `docs/adr/0004-postgresql-core-storage.md` |
| **Agent Daemon, Metrics, Network, Linux systemd** | `docs/ARCHITECTURE.md`, `docs/AGENT_INSTALLATION.md`, `docs/SECURITY_SAFETY.md` |
| **Load Balancer, Health Check, Dynamic Sync** | `docs/ARCHITECTURE.md`, `docs/adr/0005-http-load-balancer.md`, `docs/adr/0007-dynamic-lb-control-plane.md` |
| **Detection, Policy, Defense, nftables, Recovery** | `docs/SECURITY_SAFETY.md`, `docs/ARCHITECTURE.md`, `docs/adr/0006-defense-controller-decides-agent-executes.md` |
| **Frontend Dashboard (`dashboard/`)** | `docs/API_CONTRACTS.md`, `docs/ARCHITECTURE.md` |
| **Docker Level 1 Lab & Testing** | `docs/DOCKER_LAB.md`, `docs/DEVELOPMENT.md` |
| **Level 2 Multi-Host Demo (LAN / Tailscale)** | `docs/LEVEL2_RUNBOOK.md`, `docs/AGENT_INSTALLATION.md` |

---

## 2. Định nghĩa sản phẩm

**SentinelX** là nền tảng quản trị, giám sát, phát hiện bất thường và tự động bảo vệ hạ tầng **Linux server / backend** tập trung (physical/VM/Cloud/VPS/Docker lab node).  
**Không phải**: Task Manager desktop, SDK nhúng vào app khách hàng, IDS/LB đơn lẻ, hay hệ thống microservices phân tán phức tạp.

---

## 3. Quyết định kỹ thuật đã khóa (Locked Stack)

- **Core**: Python 3.12 + `uv` (`uv.lock`, `uv sync`, `uv run`)
- **Controller**: Modular Monolith (FastAPI + asyncio)
- **Database**: PostgreSQL 16 (SQLAlchemy 2.x async, `asyncpg`, Alembic — head `0011_lb_control_plane`)
- **Agent**: Python Linux daemon (`psutil`, `scapy`/`libpcap` → aggregated `NetworkFeature`, không lưu raw PCAP)
- **Defense**: Controller ra quyết định → Agent xác thực an toàn cục bộ → thực thi `nftables` / recovery
- **Load Balancer**: Python + `aiohttp` HTTP reverse proxy (Round Robin + Least In-Flight, active `/health`, hot-sync `/lb/admin/*`)
- **Dashboard**: React 19 + Vite 8 + TypeScript 6 SPA (REST + WebSocket)
- **Lab**: Docker + Docker Compose (profiles: `core`, `lab`, `attack`)

> **Cấm tự ý thêm** (trước khi có ADR): Microservices, Kafka, RabbitMQ, Redis, Kubernetes, TimescaleDB, InfluxDB, eBPF, Isolation Forest.

---

## 4. Quy tắc bắt buộc

1. **Multi-Host**: Không bao giờ giả định `Controller Host == Agent Host == LB Host == localhost`. Mọi địa chỉ mạng phải cấu hình qua YAML hoặc env var (`SENTINELX_*`).
2. **Modular Boundaries**:
   - Controller gồm 9 module: `system`, `projects`, `nodes`, `telemetry`, `detection`, `incidents`, `policy`, `defense`, `recovery`.
   - Module không import trực tiếp repository/ORM/private service của module khác.
   - `sentinelx_common` chỉ chứa wire contracts, enums, config/logging primitives, shared helpers (`ensure_utc`, `network.py`).
   - Phân biệt rõ Pydantic Wire Contract ≠ Domain logic ≠ SQLAlchemy ORM Model. Agent tuyệt đối không import Controller ORM.
3. **Defense Pipeline**: Detector chỉ phát `DetectionEvent` — không gọi trực tiếp firewall. Mọi lệnh chặn phải qua Policy → Controller Authorization → Agent `LocalSafetyValidator` → `nftables` executor (có TTL `1..86400s` và action-UUID comment ownership).
4. **Trạng thái lộ trình**:
   - Foundation (`F0–F14`): **DONE**
   - Core (`M1–M8`), Reliability Hardening (`0010`), Dynamic LB Control Plane (`0011`): **DONE**
   - Giai đoạn hiện tại: **QA Docker Level 1 → Chuẩn bị Demo Multi-Host Level 2**
5. **Git Workflow**: Không commit trực tiếp vào `main` / `dev`; luôn làm việc trên nhánh riêng tạo từ `dev`.

---

## 5. Quality Gate bắt buộc

```bash
uv run ruff check src tests scripts deploy lab
uv run mypy src tests
uv run pytest -v
```

Với thay đổi ở `dashboard/`:

```bash
cd dashboard
npm run lint
npm run test:ui
npm run build
```
