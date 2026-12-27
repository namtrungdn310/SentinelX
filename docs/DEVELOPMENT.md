# SentinelX — Hướng dẫn phát triển & Kiểm định chất lượng

## 1. Yêu cầu môi trường

- **Python 3.12** & **`uv`**
- **Node.js 20+** & **`npm`** (cho `dashboard/`)
- **PostgreSQL 16** (chạy trực tiếp hoặc qua `docker compose --profile core up -d postgres_db`)
- **Docker + Docker Compose v2** (cho Level-1 Lab & QA E2E)

---

## 2. Thiết lập & chạy local (không dùng Docker cho app)

```bash
# Cài dependencies Python (kèm dev extras)
uv sync --all-extras

# Chạy Alembic migrations (cần PostgreSQL đang bật)
uv run alembic upgrade head

# Chạy Controller (:8000)
uv run python -m sentinelx_controller.main

# Chạy Load Balancer (:8080, cấu hình qua env SENTINELX_LB_*)
uv run python -m sentinelx_lb.main

# Chạy Agent Daemon (đã có node_id + enrollment_token từ Controller)
uv run python -m sentinelx_agent.main

# Chạy Dashboard (:5174)
cd dashboard
npm ci
npm run dev
```

Hoặc dùng `Makefile`: `make install`, `make run`, `make dashboard-dev`, `make dashboard-build`, `make check`.

---

## 3. Quy chuẩn code ngắn gọn

- Tuân thủ Python 3.12 strict typing (`mypy --strict`), format/lint bằng `ruff` (`line-length = 100`).
- Không import chéo ORM/repository giữa các module trong `src/sentinelx_controller/modules/`.
- Agent tuyệt đối không import Controller ORM.
- Không hard-code `localhost` trong logic nghiệp vụ; dùng `SENTINELX_*` env vars hoặc YAML.
- Mọi timestamp lưu DB và truyền wire phải ở múi giờ UTC (`ensure_utc`).
- Thay đổi schema DB phải tạo migration mới bằng Alembic và cập nhật `tests/unit/controller/test_migration_graph.py`.

---

## 4. Cấu trúc test & Quality Gate

```text
tests/
├── unit/          # Unit tests (common, controller, agent, lb)
├── integration/   # API + SQLite end-to-end flows & multihost acceptance
└── e2e/           # Opt-in live PostgreSQL/libpcap/nftables tests (deploy/core/compose.acceptance.yaml)
```

### Bắt buộc PASS trước khi merge PR

```bash
# Backend + scripts + deploy + lab
uv run ruff check src tests scripts deploy lab
uv run mypy src tests
uv run pytest -v

# Frontend Dashboard
cd dashboard
npm run lint
npm run test:ui
npm run build
```

### Chạy QA E2E cô lập (PostgreSQL + Linux `libpcap` + `nftables`)

```bash
docker compose -f deploy/core/compose.acceptance.yaml -p sentinelx-core-qa build
docker compose -f deploy/core/compose.acceptance.yaml -p sentinelx-core-qa up -d --wait postgres controller peer observer
docker compose -f deploy/core/compose.acceptance.yaml -p sentinelx-core-qa run --rm --use-aliases agent-check
docker compose -f deploy/core/compose.acceptance.yaml -p sentinelx-core-qa run --rm capture-check
docker compose -f deploy/core/compose.acceptance.yaml -p sentinelx-core-qa exec -T controller uv run --frozen alembic check
docker compose -f deploy/core/compose.acceptance.yaml -p sentinelx-core-qa down --volumes
```

Chạy hai test service riêng để service kết thúc trước không dừng mất service đang
kiểm thử còn lại. Lệnh xóa volume ở đây chỉ dành cho project QA cô lập dùng một lần.
Demo hai laptop dùng [LEVEL2_RUNBOOK.md](LEVEL2_RUNBOOK.md) và
`uv run python scripts/level2_preflight.py --help`.

---

## 5. Git Workflow

- `main`: nhánh phát hành, chỉ nhận PR từ `dev`.
- `dev`: nhánh tích hợp chính, không commit trực tiếp.
- Mọi thay đổi tạo nhánh riêng từ `dev` (vd: `feat/...`, `fix/...`), mở PR khi toàn bộ quality gate xanh.
