# SentinelX — Kiến trúc hệ thống

## 1. Tổng quan đa máy chủ (Multi-Host)

SentinelX tách biệt rõ 4 runtime độc lập giao tiếp hoàn toàn qua HTTP/JSON và WebSocket với địa chỉ cấu hình qua YAML / env var:

```mermaid
flowchart LR
    Client["Client / Attacker"] -->|"HTTP :8080"| LB["sentinelx_lb (aiohttp)"]
    LB -->|"Proxy + /health"| B1["Backend 01 (:8080)"]
    LB -->|"Proxy + /health"| B2["Backend 02 (:8080)"]

    A1["Agent 01 (Linux daemon)"] -->|"REST Push (enroll, heartbeat, metrics, net-windows, ack)"| Ctrl["sentinelx_controller (FastAPI :8000)"]
    A2["Agent 02 (Linux daemon)"] -->|"REST Push"| Ctrl
    Ctrl -->|"Piggybacked Commands (Heartbeat)"| A1
    Ctrl -->|"Piggybacked Commands (Heartbeat)"| A2

    Ctrl -->|"asyncpg :5432"| PG["PostgreSQL 16"]
    Ctrl -->|"PUT/PATCH/POST /lb/admin/*"| LB
    UI["Dashboard SPA (:5174)"] <-->|"REST /api/v1 + WS /api/v1/ws"| Ctrl
```

> Không thành phần nào được hard-code `localhost`. Xem [docs/DOCKER_LAB.md](DOCKER_LAB.md) (Level 1) và [docs/LEVEL2_RUNBOOK.md](LEVEL2_RUNBOOK.md) (Level 2).

---

## 2. Cấu trúc các package (`src/`)

### 2.1 `sentinelx_common`
Chỉ chứa thành phần dùng chung không gắn DB/business logic:
- `contracts/`: Pydantic v2 wire contracts cho `agents`, `nodes`, `projects`, `telemetry`, `network`, `detection`, `incidents`, `policy`, `defense`, `recovery`, `command_parameters`, `realtime`.
- `config/yaml_loader.py`: nạp YAML an toàn.
- `observability/logging.py`: structured logging (text/JSON).
- `utils/`: `time.py` (`ensure_utc`), `network.py` (CIDR/IP helpers).

### 2.2 `sentinelx_controller` (Modular Monolith)
- `app.py`, `config.py`, `main.py`, `maintenance.py` (CLI dọn dữ liệu retention cũ).
- `api/`: correlation middleware, router tổng `/api/v1`, WebSocket `/api/v1/ws`.
- `infrastructure/`:
  - `database/`: async SQLAlchemy engine/session, advisory lock (`locking.py`), readiness probe.
  - `realtime/`: `RealtimeHub` (broadcast bounded timeout, tự prune socket lỗi) + `CommittedPublisher` (chỉ phát WS sau khi transaction DB commit).
- `modules/` (9 feature modules, mỗi module tách `models.py`, `repository.py`, `service.py`, `router.py`):
  1. `system`: `/health`, `/ready`, agent bundle info & download (`bundle_service.py`).
  2. `projects`: CRUD project, dynamic LB control plane (`lb_coordinator.py`, `lb_router.py`).
  3. `nodes`: node registry, enrollment tokens, enroll, heartbeat, project/node telemetry presets.
  4. `telemetry`: resource metrics (`service.py`) & network aggregate windows (`network_service.py`), retention (`maintenance.py`).
  5. `detection`: `DetectionEngine` + 6 detector (CPU, Memory, Disk, SYN Flood, Port Scan, Traffic Spike) + state DB theo node (`detection_node_state`).
  6. `incidents`: gom nhóm event theo `correlation_key` + quiet period trước khi auto-resolve.
  7. `policy`: `PolicyEngine` stateless, đánh giá policy & IP whitelist, lưu `policy_decisions` & cooldown DB (`policy_execution_state`).
  8. `defense`: tạo/quản lý `defense_actions`, cấp phát lệnh Command Protocol v2 có lease + `delivery_token`, xử lý ACK.
  9. `recovery`: tự động quét TTL hết hạn (`scan-expired`), tạo `UNBLOCK_IP_NFTABLES`, retry backoff, gỡ chặn thủ công (`revert`).

### 2.3 `sentinelx_agent`
- `cli.py`, `main.py`, `config.py` (`AgentSettings` flat env `SENTINELX_*`), `identity.py`, `client.py`, `daemon.py`, `telemetry.py` (`TelemetryBatcher`).
- `collectors/`: `RealResourceCollector` (`psutil` + `/proc`).
- `network/`: `capture.py` (`scapy`/`libpcap` chỉ lấy metadata header, không lưu raw PCAP), `aggregation.py` (sliding window), `runtime.py`.
- `defense/`:
  - `validator.py`: `LocalSafetyValidator` (chặn thao tác lên loopback, Controller IP/DNS, local IPs, `protected_cidrs`, service hệ thống).
  - `journal.py`: SQLite receipt journal cục bộ để idempotent khi Controller retry lệnh.
  - `processor.py`: hàng đợi lệnh giới hạn, điều phối executor theo chế độ.
  - `executors/`: `nftables.py` (table `inet sentinelx`, owner UUID comment, bounded TTL), `simulated.py` (safe mode mặc định), `noop.py`. `recovery.py` là mã thử nghiệm/legacy, không được worker quảng bá hoặc dispatch trong cấu hình systemd hiện tại.
  - Heartbeat mang `runtime_status` cho resource/capture/executor. ONLINE chỉ là liveness; capture thiếu capability có thể degraded trong khi resource vẫn ready.

### 2.4 `sentinelx_lb`
Cấu trúc phẳng (env `SENTINELX_LB_*`):
- `config.py`, `main.py`, `server.py` (aiohttp app + `/health`, `/lb/status`, `/lb/admin/*`, catch-all proxy).
- `pool.py`: danh sách `Backend` với 2 cờ độc lập `is_healthy` (active probe) và `admin_enabled` (drain thủ công). Chỉ route khi `is_healthy and admin_enabled`.
- `balancer.py`: `round_robin` và `least_in_flight`.
- `health.py`: vòng lặp active HTTP `/health` check với `failure_threshold` / `success_threshold`.
- `proxy.py`: reverse proxy giữ headers/status, tracking `in_flight` và error counters.
- Một instance LB chỉ có một project sở hữu. Desired config và drain lưu PostgreSQL;
  Controller supervisor đối soát mỗi khoảng 15 giây, độc lập browser. GET status chỉ đọc;
  ghi cấu hình commit DB trước khi gọi LB, sync thất bại hiển thị pending/unreachable và retry.
  Runtime từ chối owner khác hoặc ghi trực tiếp ngoài Controller khi đang được sở hữu.

Metric tài nguyên idempotent theo `(node_id, observed_at)`, giữ đầy đủ process metadata
qua REST. Với retry, `processed_count` là số dòng mới; batch toàn trùng trả 0.
CPU detector dùng ba mẫu liên tiếp: nếu cadence 5 giây, ba timestamp trải dài 10 giây;
không mặc định gọi đó là một cửa sổ 15 giây.

---

## 3. Pipeline phát hiện → phòng thủ → khôi phục

```mermaid
flowchart TD
    T["Batch Metric / Network Window"] --> Tx["DB Transaction + Advisory/Row Lock"]
    Tx --> Det["DetectionEngine (6 detectors)"]
    Det --> Inc["Incident Correlation (correlation_key)"]
    Inc --> Pol["PolicyEngine (whitelist + protected CIDRs + DB cooldown)"]
    Pol --> Def["DefenseAction (PENDING, Command Protocol v2)"]
    Def -->|"Heartbeat Poll (lease + delivery_token)"| Ag["Agent CommandProcessor"]
    Ag --> Val["LocalSafetyValidator + SQLite Journal"]
    Val --> Exec["NftablesDefenseExecutor / ServiceRecoveryExecutor / Simulated"]
    Exec -->|"POST /defense/actions/{id}/ack"| Ack["APPLIED / SIMULATED / SKIPPED / FAILED"]
    Ack -->|"effective_until expired / manual revert"| Rec["RecoveryAction -> UNBLOCK_IP_NFTABLES"]
    Tx -->|"After Commit Only"| Pub["CommittedPublisher -> RealtimeHub WS"]
```

### Danh sách 6 Detector hiện có

| Detector | Nguồn | Điều kiện chính |
|---|---|---|
| `cpu_threshold_detector` | `telemetry_metric_samples` | Vượt ngưỡng liên tiếp theo `cpu_overload_window_seconds` |
| `memory_threshold_detector` | `telemetry_metric_samples` | Vượt ngưỡng liên tiếp |
| `disk_threshold_detector` | `telemetry_metric_samples` | Vượt ngưỡng liên tiếp (bỏ qua khi `disk_usage_pct` = `NULL`) |
| `syn_flood_detector` | `telemetry_network_windows` | Lưu lượng SYN cao và tỷ lệ SYN/ACK bất thường theo `source_ip` |
| `port_scan_detector` | `telemetry_network_windows` | Số cổng đích phân biệt cao từ cùng `source_ip` |
| `traffic_spike_detector` | `telemetry_network_windows` | Đột biến packet/byte rate (bao gồm UDP flood) |

---

## 4. Dynamic LB Control Plane (ADR-0007)

- Controller lưu cấu hình LB theo từng project tại `projects.lb_config` (JSONB) và vai trò từng node tại `nodes.lb_role` (`standalone` | `lb_backend`), `lb_backend_port`, `lb_health_path`.
- Khi project bật LB hoặc thay đổi node/algorithm/backend state, `ProjectLBCoordinator` đẩy cấu hình trực tiếp xuống `sentinelx_lb` qua các endpoint `/lb/admin/*` có xác thực token `SENTINELX_LB_ADMIN_TOKEN`.
- Trạng thái định tuyến tách bạch: **sức khỏe thực (`is_healthy`)** do LB tự probe `/health`, và **bật/tắt quản trị (`admin_enabled`)** do Controller/Dashboard điều khiển (Drain thủ công).

---

## 5. Dashboard & Realtime Reconciliation

- 10 hash routes: `#projects`, `#overview`, `#hosts`, `#load-balancer`, `#metrics`, `#events`, `#incidents`, `#defense`, `#policies`, `#settings` (+ `AuthView`).
- `useWebSocket.ts` mở `/api/v1/ws`, gửi `ping` mỗi 8 giây đo RTT, tự reconnect cố định sau `3000ms` khi rớt mạng.
- `useInfrastructure.ts` xử lý trực tiếp sự kiện realtime (giới hạn `120` mẫu metric/node), và tự gọi REST reconciliation (nodes, incidents, defense actions, detection events) mỗi khi WebSocket kết nối lại.
- Auth của Dashboard hiện là **demo client-side gate** (`localStorage`, tài khoản mặc định `admin@sentinelx.com` / `P@ssw0rd`). Server-side JWT/RBAC nằm ngoài phạm vi Core hiện tại.
