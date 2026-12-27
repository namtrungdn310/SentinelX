# SentinelX — API & Realtime Contracts

Tài liệu đồng bộ trực tiếp với OpenAPI của `sentinelx_controller` (**57 REST endpoints + 1 WebSocket**) và `sentinelx_lb` (**6 endpoints**).

---

## 1. Quy ước chung & Xác thực

- **Base URL Controller**: `/api/v1` (mọi timestamp dùng UTC ISO-8601).
- **Agent Authentication**:
  - Đăng ký ban đầu bằng `enrollment_token` một lần tại `POST /api/v1/nodes/enroll` → nhận `agent_id`.
  - Mọi request heartbeat/telemetry/ACK tiếp theo xác thực qua cặp `(node_id, agent_id)`.
  - ACK lệnh Command Protocol v2 bắt buộc kèm `delivery_token` do Controller cấp khi lease lệnh.
- **Controller → LB Authentication**: Header `Authorization: Bearer <SENTINELX_LB_ADMIN_TOKEN>` (hoặc `X-SentinelX-LB-Token`).
- **Operator REST (Dashboard)**: Chưa áp dụng server-side JWT/RBAC (phạm vi Phase 2 / M9); triển khai trong mạng quản trị tin cậy.

### Bổ sung hợp đồng readiness (`0012`)

- `ProjectResponse.lb_endpoint`: endpoint độc quyền đã chuẩn hóa; giữ claim khi đang
  tắt nhưng chưa dọn runtime thành công. Trùng endpoint trả 409. Đổi endpoint cần tắt,
  sync thành công rồi mới bật endpoint mới.
- GET trạng thái LB không ghi runtime. `sync_status=pending` chỉ drift giữa desired
  và runtime; supervisor hoặc POST `/load-balancer/sync` thực hiện đối soát.
- PUT `/lb/admin/config` kiểm tra toàn bộ payload trước khi thay đổi; nhận
  `owner_project_id`, backend `admin_enabled`, `release_owner`. Owner khác trả 409.
  Release cần đúng owner và pool rỗng. `healthy_backends` tính probe health độc lập
  với `routable_backends` (healthy và admin enabled).
- Heartbeat nhận `runtime_status`: `resource`, `network`, `executor` thuộc
  `disabled|starting|ready|degraded`, `network_error` tối đa 160 ký tự,
  `resource_observed_at`. Đọc trong `NodeResponse.agent_capabilities.runtime_status`;
  push `node_status` cũng mang capabilities. Agent cũ không có trường này vẫn hợp lệ,
  UI hiển thị chưa có báo cáo.
- Metric retry cùng node/timestamp không ghi trùng. `processed_count` tính dòng
  mới. REST history giữ đủ sáu trường `top_process_*`; lần ghi thành công đầu tiên
  là dữ liệu chuẩn cho timestamp đó, không ghi đè bằng retry.
- Action hiện thực thi: block/unblock nftables và alert-only. Enum legacy resource
  giữ để đọc lịch sử; gửi mới các action chưa hỗ trợ trả 422.

---

## 2. Controller REST Endpoints (`/api/v1`)

### System & Self-Service Bundle (4)
| Method | Path | Mục đích |
|---|---|---|
| `GET` | `/api/v1/system/health` | Liveness probe |
| `GET` | `/api/v1/system/ready` | Readiness probe (kiểm tra PostgreSQL) |
| `GET` | `/api/v1/system/agent-bundle` | Metadata gói Agent (release, filename, sha256, size) |
| `GET` | `/api/v1/system/agent-bundle/download` | Tải file `.tar.gz` Agent bundle |

### Projects & Dynamic LB Control Plane (12)
| Method | Path | Mục đích |
|---|---|---|
| `GET` | `/api/v1/projects` | Danh sách project |
| `POST` | `/api/v1/projects` | Tạo project (có thể kèm `load_balancer` config) |
| `GET` | `/api/v1/projects/{project_id}` | Chi tiết project |
| `PATCH` | `/api/v1/projects/{project_id}` | Cập nhật tên, mô tả, cấu hình LB |
| `GET` | `/api/v1/projects/{project_id}/settings` | Đọc preset telemetry/detection của project |
| `PUT` | `/api/v1/projects/{project_id}/settings` | Cập nhật preset (`balanced`, `high_sensitivity`, `resource_saving`) |
| `GET` | `/api/v1/projects/{project_id}/load-balancer` | Trạng thái live hợp nhất từ DB + `sentinelx_lb` |
| `PUT` | `/api/v1/projects/{project_id}/load-balancer` | Lưu & đồng bộ cấu hình LB xuống proxy |
| `PATCH` | `/api/v1/projects/{project_id}/load-balancer/algorithm` | Đổi thuật toán (`round_robin` / `least_in_flight`) |
| `POST` | `/api/v1/projects/{project_id}/load-balancer/backends/{node_id}/state` | Bật/tắt (Drain) backend thủ công |
| `POST` | `/api/v1/projects/{project_id}/load-balancer/sync` | Ép đồng bộ lại pool LB |
| `POST` | `/api/v1/projects/{project_id}/policy/evaluate` | Đánh giá thử một `DetectionEvent` theo policy project |

### Nodes, Enrollment & Heartbeat (11)
| Method | Path | Mục đích |
|---|---|---|
| `GET` | `/api/v1/nodes` | Danh sách node (lọc `project_id`, `status`) |
| `POST` | `/api/v1/nodes` | Đăng ký node (hỗ trợ `lb_role`, `lb_backend_port`, `lb_health_path`) |
| `GET` | `/api/v1/nodes/{node_id}` | Chi tiết node |
| `PATCH` | `/api/v1/nodes/{node_id}` | Cập nhật hostname/IP/LB role |
| `DELETE` | `/api/v1/nodes/{node_id}` | Xóa node |
| `PUT` | `/api/v1/nodes/{node_id}/settings` | Ghi đè preset telemetry/detection theo node |
| `GET` | `/api/v1/nodes/{node_id}/enrollment-tokens` | Danh sách token đăng ký |
| `POST` | `/api/v1/nodes/{node_id}/enrollment-tokens` | Cấp token một lần mới |
| `POST` | `/api/v1/nodes/{node_id}/enrollment-tokens/{token_id}/revoke` | Thu hồi token |
| `POST` | `/api/v1/nodes/enroll` | Agent đăng ký bằng `enrollment_token` → nhận `agent_id` |
| `POST` | `/api/v1/nodes/heartbeat` | Heartbeat + đồng bộ chu kỳ telemetry + nhận lệnh Command Protocol v2 |

### Telemetry (4)
| Method | Path | Mục đích |
|---|---|---|
| `POST` | `/api/v1/telemetry/metrics` | Agent đẩy batch metric tài nguyên (`samples[]`) |
| `GET` | `/api/v1/telemetry/nodes/{node_id}/metrics` | Truy vấn lịch sử metric tài nguyên |
| `POST` | `/api/v1/telemetry/network-features` | Agent đẩy batch cửa sổ đặc trưng mạng (`windows[]`) |
| `GET` | `/api/v1/telemetry/nodes/{node_id}/network-features` | Truy vấn lịch sử cửa sổ mạng |

### Detection & Incidents (6)
| Method | Path | Mục đích |
|---|---|---|
| `GET` | `/api/v1/detection-events` | Danh sách detection events (lọc `node_id`, `incident_id`, `severity`, thời gian) |
| `GET` | `/api/v1/detection-events/{event_id}` | Chi tiết một detection event |
| `GET` | `/api/v1/incidents` | Danh sách incident |
| `GET` | `/api/v1/incidents/{incident_id}` | Chi tiết incident kèm danh sách events |
| `PATCH` | `/api/v1/incidents/{incident_id}` | Cập nhật trạng thái (`RESOLVED`, `FALSE_POSITIVE`, ...) |
| `DELETE` | `/api/v1/incidents/{incident_id}` | Xóa incident |

### Policies & IP Whitelist (10)
| Method | Path | Mục đích |
|---|---|---|
| `GET` | `/api/v1/defense-policies` | Danh sách policies |
| `POST` | `/api/v1/projects/{project_id}/defense-policies` | Tạo policy mới |
| `POST` | `/api/v1/projects/{project_id}/defense-policies/seed-defaults` | Khởi tạo bộ policy mặc định theo detector |
| `GET` | `/api/v1/defense-policies/{policy_id}` | Chi tiết policy |
| `PATCH` | `/api/v1/defense-policies/{policy_id}` | Sửa action/tham số/cooldown/duration/bật tắt |
| `DELETE` | `/api/v1/defense-policies/{policy_id}` | Xóa policy |
| `GET` | `/api/v1/projects/{project_id}/ip-whitelist` | Danh sách IP/CIDR whitelist |
| `POST` | `/api/v1/projects/{project_id}/ip-whitelist` | Thêm IP/CIDR vào whitelist |
| `DELETE` | `/api/v1/ip-whitelist/{whitelist_id}` | Xóa mục whitelist |
| `GET` | `/api/v1/policy-decisions` | Lịch sử quyết định policy (audit snapshot) |

### Defense & Recovery (9)
| Method | Path | Mục đích |
|---|---|---|
| `GET` | `/api/v1/defense/actions` | Danh sách lệnh phòng thủ |
| `POST` | `/api/v1/defense/actions` | Tạo lệnh thủ công (vd: Manual Block IP) |
| `GET` | `/api/v1/defense/actions/{action_id}` | Chi tiết lệnh |
| `POST` | `/api/v1/defense/actions/{action_id}/ack` | Agent báo kết quả thực thi (kèm `delivery_token`) |
| `POST` | `/api/v1/defense/actions/{action_id}/cancel` | Hủy lệnh đang `PENDING`/`SENT` |
| `GET` | `/api/v1/recovery/actions` | Danh sách recovery actions |
| `GET` | `/api/v1/recovery/actions/{recovery_id}` | Chi tiết recovery action |
| `POST` | `/api/v1/recovery/actions/{action_id}/revert` | Gỡ chặn thủ công cho một `defense_action` |
| `POST` | `/api/v1/recovery/scan-expired` | Quét thủ công các block hết hạn `effective_until` |

### Realtime Status (1)
| Method | Path | Mục đích |
|---|---|---|
| `GET` | `/api/v1/ws/status` | Số kết nối WebSocket đang hoạt động |

---

## 3. Load Balancer Endpoints (`sentinelx_lb`)

| Method | Path | Auth | Mục đích |
|---|---|---|---|
| `GET` | `/health` | Public | Liveness của LB process |
| `GET` | `/lb/status` | Public | Pool backends, algorithm, stats (`in_flight`, errors, `is_healthy`, `admin_enabled`) |
| `PUT` | `/lb/admin/config` | Bearer token | Hot-replace pool membership & health check config |
| `PATCH` | `/lb/admin/algorithm` | Bearer token | Đổi thuật toán cân bằng tải |
| `POST` | `/lb/admin/backends/state` | Bearer token | Bật/tắt (drain) backend theo URL hoặc name |
| `*` | `/{tail:.*}` | Public | Catch-all HTTP reverse proxy |

---

## 4. WebSocket Realtime (`/api/v1/ws`)

Mọi frame đều có dạng envelope:

```json
{
  "event": "metric_update",
  "data": { },
  "timestamp": "2026-12-20T00:00:00Z"
}
```

12 loại event (`RealtimeEventType`):
`metric_update`, `network_feature_update`, `node_status`, `detection_alert`, `incident_alert`, `incident_update`, `defense_action_created`, `defense_action_updated`, `defense_action_reverted`, `recovery_completed`, `ping`, `pong`.

---

## 5. Payload trọng yếu

- **Metric Sample (`POST /api/v1/telemetry/metrics`)**:
  - `node_id`, `agent_id`, `sequence`, `sent_at`, `samples[]`.
  - Mỗi sample: `observed_at`, `cpu_percent`, `memory_percent`, `disk_percent` (nullable), `network_rx_bytes` (nullable), `network_tx_bytes` (nullable).
  - `future_skew_seconds` mặc định `300` giây.
- **Network Window (`POST /api/v1/telemetry/network-features`)**:
  - `node_id`, `agent_id`, `sequence`, `sent_at`, `windows[]`.
  - Mỗi window: `window_id` (idempotency theo `(node_id, window_id)`), `window_start`, `window_end`, `interface`, `features[]` (tổng hợp theo flow/source_ip, không có payload gói tin), `omitted_packets`, `skipped_windows`.
- **Command Protocol v2 (`heartbeat` → `commands[]` → `ack`)**:
  - Trạng thái lệnh: `PENDING` → `SENT` (có `leased_until`, `delivery_token`, `attempts`) → `APPLIED` | `SIMULATED` | `SKIPPED` | `FAILED` | `EXPIRED` | `CANCELLED` → `REVERTED`.
  - `duration_seconds` bắt buộc trong `1..86400` (không cho phép chặn vĩnh viễn).
  - `SUPPORTED_ACTIONS`: `BLOCK_IP_NFTABLES`, `UNBLOCK_IP_NFTABLES`, `ALERT_ONLY`, `RESTART_SERVICE`, `CLEAR_OS_CACHE`, `ADAPTIVE`.
