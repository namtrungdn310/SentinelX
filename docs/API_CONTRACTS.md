# SentinelX — API & Realtime Contracts

Tài liệu đồng bộ trực tiếp với OpenAPI của `sentinelx_controller` (**64 REST endpoints + 1 WebSocket**) và `sentinelx_lb` (**6 endpoints**).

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
| `GET` | `/api/v1/projects/{project_id}/settings` | Đọc mặc định của dự án, độc lập với cấu hình riêng từng máy |
| `PUT` | `/api/v1/projects/{project_id}/settings` | Ghi đè cấu hình mọi máy và đặt mặc định cho máy mới (`balanced`, `high_sensitivity`, `resource_saving`) |
| `GET` | `/api/v1/projects/{project_id}/load-balancer` | Trạng thái live hợp nhất từ DB + `sentinelx_lb` |
| `PUT` | `/api/v1/projects/{project_id}/load-balancer` | Lưu & đồng bộ cấu hình LB xuống proxy |
| `PATCH` | `/api/v1/projects/{project_id}/load-balancer/algorithm` | Đổi thuật toán (`round_robin` / `least_in_flight`) |
| `POST` | `/api/v1/projects/{project_id}/load-balancer/backends/{node_id}/state` | Bật/tắt (Drain) backend thủ công |
| `POST` | `/api/v1/projects/{project_id}/load-balancer/sync` | Ép đồng bộ lại pool LB |
| `POST` | `/api/v1/projects/{project_id}/policy/evaluate` | Đánh giá thử một `DetectionEvent` theo policy project |

Dashboard gửi `expected_load_balancer` cùng `load_balancer` khi PATCH dự án, kể cả khi bật/tắt. Controller so sánh cấu hình gốc trong khóa ghi của dự án. Nếu đã thay đổi, Controller trả `409` trước khi ghi hay đồng bộ LB. Các client cũ bỏ qua trường này vẫn ghi theo cơ chế cũ.

Khi đã đặt `SENTINELX_DEFAULT_LB_URL`, Controller từ chối đổi địa chỉ quản trị LB qua POST, PATCH và PUT (`403`), kể cả khi LB tắt. Dự án đã có địa chỉ riêng vẫn giữ địa chỉ đó. Hệ thống nhiều LB có thể đặt `SENTINELX_ALLOW_CUSTOM_LB_URLS=true` để cho phép API cấu hình địa chỉ riêng. Dashboard chỉ hiển thị địa chỉ. `health_path` là đường dẫn mặc định bắt đầu bằng một dấu `/`, từng máy có thể ưu tiên `lb_health_path` riêng.

### Nodes, Enrollment & Heartbeat (11)
| Method | Path | Mục đích |
|---|---|---|
| `GET` | `/api/v1/nodes` | Danh sách node (lọc `project_id`, `status`) |
| `POST` | `/api/v1/nodes/provision` | Nhận `project_id` và `display_name` tùy chọn. Trả `node` chờ kết nối, `enrollment_token` dùng một lần và `expires_at` sau 1 giờ. |
| `POST` | `/api/v1/nodes` | Đăng ký node (hỗ trợ `lb_role`, `lb_backend_port`, `lb_health_path`) |
| `GET` | `/api/v1/nodes/{node_id}` | Chi tiết node |
| `PATCH` | `/api/v1/nodes/{node_id}` | Cập nhật tên hiển thị hoặc cấu hình LB. Chỉ sửa hostname/IP khi máy còn chờ đăng ký. |
| `DELETE` | `/api/v1/nodes/{node_id}` | Xóa node |
| `PUT` | `/api/v1/nodes/{node_id}/settings` | Ghi đè preset telemetry/detection theo node |
| `GET` | `/api/v1/nodes/{node_id}/enrollment-tokens` | Danh sách token đăng ký |
| `POST` | `/api/v1/nodes/{node_id}/enrollment-tokens` | Cấp token một lần mới |
| `POST` | `/api/v1/nodes/{node_id}/enrollment-tokens/{token_id}/revoke` | Thu hồi token |
| `POST` | `/api/v1/nodes/enroll` | Agent đăng ký bằng `enrollment_token` → nhận `agent_id` |
| `POST` | `/api/v1/nodes/heartbeat` | Báo chu kỳ thực tế qua `running_cadence`, nhận chu kỳ tiếp theo và lệnh Command Protocol v2 |

Tên hiển thị `display_name` có từ 1 đến 60 ký tự sau khi cắt khoảng trắng hai đầu.
Gửi `null` để dùng lại hostname, bỏ qua trường để giữ nguyên tên hiện tại.
Sau khi Agent đăng ký, đổi `hostname` hoặc `ip_address` qua PATCH trả về HTTP 409,
kể cả khi máy đang offline. Agent cung cấp hostname lúc đăng ký, IP do quản trị viên khai báo khi thêm máy.
Khi chỉ đổi tên hiển thị, Controller giữ nguyên cấu hình LB và gửi sự kiện WebSocket
`node_renamed` gồm `project_id`, `node_id`, `display_name` sau khi lưu thành công.

### Telemetry (4)
| Method | Path | Mục đích |
|---|---|---|
| `POST` | `/api/v1/telemetry/metrics` | Agent đẩy batch metric tài nguyên (`samples[]`) |
| `GET` | `/api/v1/telemetry/nodes/{node_id}/metrics` | Truy vấn lịch sử metric tài nguyên |
| `POST` | `/api/v1/telemetry/network-features` | Agent đẩy batch cửa sổ đặc trưng mạng (`windows[]`) |
| `GET` | `/api/v1/telemetry/nodes/{node_id}/network-features` | Truy vấn lịch sử cửa sổ mạng |

### Detection & Incidents (7)
| Method | Path | Mục đích |
|---|---|---|
| `GET` | `/api/v1/detection-events` | Danh sách detection events (lọc `node_id`, `incident_id`, `severity`, thời gian) |
| `GET` | `/api/v1/detection-events/{event_id}` | Chi tiết một detection event |
| `GET` | `/api/v1/incidents` | Danh sách sự cố kèm quyết định gần nhất `latest_decision` nếu có |
| `GET` | `/api/v1/incidents/{incident_id}` | Chi tiết sự cố kèm tối đa 100 sự kiện và 100 quyết định gần nhất (`decisions`) |
| `PATCH` | `/api/v1/incidents/{incident_id}` | Chuyển sang `RESOLVED` hoặc `FALSE_POSITIVE` trả HTTP 409 khi còn lệnh chặn đang chờ hoặc chưa gỡ |
| `DELETE` | `/api/v1/incidents/{incident_id}` | Xóa incident |
| `POST` | `/api/v1/incidents/resolved/delete` | Xóa vĩnh viễn các sự cố đã chọn ở trạng thái `RESOLVED` |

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

### Defense & Recovery (11)
| Method | Path | Mục đích |
|---|---|---|
| `GET` | `/api/v1/defense/protections/{project_id}` | Địa chỉ bảo vệ cố định theo nhóm `infrastructure`, `controller` và `lb`. Mỗi máy còn tự bảo vệ các địa chỉ của chính mình. |
| `GET` | `/api/v1/defense/actions` | Danh sách lệnh phòng thủ. Thêm `firewall_history=true` để loại các lệnh đã ẩn khỏi danh sách và tổng số. |
| `POST` | `/api/v1/defense/history/delete` | Ẩn lệnh đã kết thúc khỏi lịch sử tường lửa. Giữ kết quả để đối chiếu trong chi tiết sự cố. |
| `POST` | `/api/v1/defense/actions` | Tạo lệnh thủ công (vd: Manual Block IP) |
| `GET` | `/api/v1/defense/actions/{action_id}` | Chi tiết lệnh |
| `POST` | `/api/v1/defense/actions/{action_id}/ack` | Agent báo kết quả thực thi (kèm `delivery_token`) |
| `POST` | `/api/v1/defense/actions/{action_id}/cancel` | Hủy lệnh chưa giao (`PENDING`). Lệnh đã giao trả HTTP 409 |
| `GET` | `/api/v1/recovery/actions` | Danh sách recovery actions |
| `GET` | `/api/v1/recovery/actions/{recovery_id}` | Chi tiết recovery action |
| `POST` | `/api/v1/recovery/actions/{action_id}/revert` | Gỡ chặn thủ công cho một `defense_action` |
| `POST` | `/api/v1/recovery/scan-expired` | Quét thủ công các block hết hạn `effective_until` |

Hai API xóa theo lựa chọn nhận `project_id` (UUID) và `ids` (từ 1 đến 1.000 UUID riêng biệt). Thành công trả HTTP 204. Nếu có mục thuộc dự án khác, đã bị xóa hoặc không còn đủ điều kiện, Controller trả HTTP 409 và hủy toàn bộ thay đổi.

Lịch sử tường lửa chỉ cho xóa các lệnh chặn, gỡ chặn và giới hạn tốc độ ở trạng thái `FAILED`, `REVERTED`, `SIMULATED`, `SKIPPED`, `EXPIRED`, `CANCELLED` hoặc lệnh gỡ chặn `UNBLOCK_IP_NFTABLES` đã `APPLIED`. Lệnh chặn đang `APPLIED` vẫn được giữ khi hết TTL để chờ xác nhận gỡ.

`latest_decision` và `decisions` phản ánh quyết định tại thời điểm đánh giá. Đối chiếu `incident_id` trong `/defense/actions` để xác định kết quả thực thi. Chỉ tính lệnh `BLOCK_IP_NFTABLES` đã xác nhận `APPLIED` và còn thời hạn. Khi hết hạn, chờ xác nhận gỡ trước khi kết luận đã gỡ.

`agent_capabilities.running_cadence` phản ánh lần báo gần nhất của Agent. Các trường `telemetry`, `window` và `step` lần lượt là chu kỳ lấy mẫu tài nguyên, độ dài cửa sổ mạng và bước trượt, tính bằng giây. Agent cũ có thể bỏ qua trường này. Cấu hình mong muốn nằm trong `agent_capabilities.settings`.

### Realtime và lịch sử hoạt động (3)
| Method | Path | Mục đích |
|---|---|---|
| `GET` | `/api/v1/ws/status` | Số kết nối WebSocket đang hoạt động |
| `GET` | `/api/v1/projects/{project_id}/activity` | Mảng `RealtimeMessage` của dự án, mới nhất trước. `limit` từ 1 đến 50, mặc định 5. Chỉ trả các trường phục vụ hiển thị. |
| `GET` | `/api/v1/projects/{project_id}/journal` | Gộp hoạt động với các lần phát hiện bất thường. `limit` từ 1 đến 100, mặc định 50. Lọc theo `node_id` và `since` (thời điểm có múi giờ, bao gồm mốc bắt đầu). |

Nhật ký trả `items` theo thời gian và `data.record_id` giảm dần. Khi `next_cursor` khác `null`, gửi lại `at` và `key` của con trỏ dưới tên `before` và `before_id`, giữ nguyên bộ lọc. Thiếu một trong hai trường trả 422. Máy ngoài dự án trả 404.

---

## 3. Load Balancer Endpoints (`sentinelx_lb`)

| Method | Path | Auth | Mục đích |
|---|---|---|---|
| `GET` | `/health` | Public | Liveness của LB process |
| `GET` | `/lb/status` | Public | Pool backends, algorithm, stats (`in_flight`, errors, `is_healthy`, `admin_enabled`) |
| `PUT` | `/lb/admin/config` | Bearer token | Hot-replace pool membership & health check config |
| `PATCH` | `/lb/admin/algorithm` | Bearer token | Đổi thuật toán cân bằng tải |
| `POST` | `/lb/admin/backends/state` | Bearer token | Bật/tắt (drain) backend theo URL hoặc name |

Khi bật kiểm tra sức khỏe, backend mới trong nhóm động có `health_state="checking"` và `is_healthy=false` cho đến khi kiểm tra xong. Dashboard xác nhận lệnh bật hoặc tạm rút khi `sync_status="synced"`, `reachable=true` và trạng thái quản trị khớp với yêu cầu. Lệnh tắt LB hoàn tất khi `sync_status="disabled"`. HTTP 200 khi lưu cấu hình chưa đủ để xác nhận proxy đã áp dụng.
| `*` | `/{tail:.*}` | Public | Catch-all HTTP reverse proxy |

---

### Luồng phân phối yêu cầu

`GET /api/v1/projects/{project_id}/load-balancer/traffic` mở luồng SSE (`text/event-stream`) cho dự án đang bật LB. Controller lấy dữ liệu trực tiếp từ `GET /lb/admin/traffic?project_id=…` của LB bằng thông tin xác thực quản trị. LB kiểm tra dự án sở hữu trước khi mở luồng và đóng luồng khi trả lại quyền sở hữu.

Mỗi bản tin `data` là mảng JSON gồm các cặp `[node_id, số_lượng]` theo thứ tự điều phối. `[]` báo kết nối hoặc duy trì luồng sau 5 giây yên lặng. Không có dữ liệu yêu cầu, địa chỉ client hay token trong bản tin. Khi có quá nhiều yêu cầu cùng lúc, LB giữ thứ tự 16 yêu cầu đầu của mỗi đợt và nhóm phần còn lại theo máy đích. Luồng chỉ truyền sự kiện mới, không phát lại khi kết nối lại. Số liệu tổng lấy từ trạng thái LB.

## 4. WebSocket Realtime (`/api/v1/ws`)

Mọi frame đều có dạng envelope:

```json
{
  "event": "metric_update",
  "data": { },
  "timestamp": "2026-12-20T00:00:00Z"
}
```

15 loại event (`RealtimeEventType`):
`metric_update`, `network_feature_update`, `node_status`, `node_renamed`, `dashboard_changed`, `admin_action`, `detection_alert`, `incident_alert`, `incident_update`, `defense_action_created`, `defense_action_updated`, `defense_action_reverted`, `recovery_completed`, `ping`, `pong`.

`admin_action` ghi lại thao tác quản trị bằng `id`, `project_id`, `node_id` nếu có và `message`. Controller chỉ lưu mô tả đã chọn, không lưu nội dung yêu cầu hay token.

Sau khi ghi thành công, `dashboard_changed` thông báo nhóm dữ liệu cần đọc lại. `data.scope` nhận một trong các giá trị `inventory` (dự án, máy chủ, cấu hình LB), `settings`, `policies` (gồm danh sách an toàn), `incidents` hoặc `lb`. Sự kiện chỉ mang tên nhóm, không lưu vào lịch sử hoạt động. Đổi riêng tên hiển thị vẫn dùng `node_renamed`.

---

## 5. Payload trọng yếu

- **Metric Sample (`POST /api/v1/telemetry/metrics`)**:
  - `node_id`, `agent_id`, `sequence`, `sent_at`, `samples[]`.
  - Mỗi sample: `observed_at`, `cpu_percent`, `memory_percent`, `disk_percent` (nullable), `network_rx_bytes` (nullable), `network_tx_bytes` (nullable).
  - Trường tùy chọn `service_memory` gồm `unit`, `current_bytes` và `high_bytes` của một systemd unit dùng cgroup v2. Có trong luồng trực tiếp và cửa sổ phát hiện. Lịch sử metric toàn máy không lưu trường này. Sự kiện `service_memory_percent` lưu số byte thực, ngân sách, phần trăm RAM toàn máy và tên dịch vụ trong `extra_context`.
  - `future_skew_seconds` mặc định `300` giây.
- **Network Window (`POST /api/v1/telemetry/network-features`)**:
  - `node_id`, `agent_id`, `sequence`, `sent_at`, `windows[]`.
  - Mỗi window: `window_id` (idempotency theo `(node_id, window_id)`), `window_start`, `window_end`, `interface`, `features[]` (tổng hợp theo flow/source_ip, không có payload gói tin), `omitted_packets`, `skipped_windows`.
- **Command Protocol v2 (`heartbeat` → `commands[]` → `ack`)**:
  - Trạng thái lệnh: `PENDING` → `SENT` (có `leased_until`, `delivery_token`, `attempts`) → `APPLIED` | `SIMULATED` | `SKIPPED` | `FAILED` | `EXPIRED` | `CANCELLED` → `REVERTED`.
  - `duration_seconds` bắt buộc trong `1..86400` (không cho phép chặn vĩnh viễn).
  - Agent gửi `supported_actions` gồm `BLOCK_IP_NFTABLES`, `UNBLOCK_IP_NFTABLES`, `ALERT_ONLY` và hai khả năng Level 2 khi bật. Các lệnh cũ `RESTART_SERVICE`, `CLEAR_OS_CACHE`, `ADAPTIVE` vẫn bị từ chối.
  - Chính sách `cpu_threshold_detector` có thể chọn `RESTART_WORKLOAD`, `memory_exhaustion_detector` có thể chọn `CLEAR_APP_CACHE`. Cả hai yêu cầu `block_duration_seconds=0`, `cooldown_seconds>=30`, `target_params={}`. Lệnh do chính sách tạo có `target_ip=null`, payload chỉ chứa `target=sentinelx-demo-workload.service` và `observed_at` dạng ISO 8601 có múi giờ.
  - ACK `APPLIED` cần `execution_metadata` gồm `executor=service_recovery`, `verified=true`, `action`, `target`, `previous_pid`, `pid`. Khởi động lại cần PID mới. Dọn danh mục cần giữ PID, có `released_pages>0`, `before_bytes>after_bytes>0`. Tác vụ đã kết thúc trả `SKIPPED`.

### Tự nhận diện máy Linux

`GET /api/v1/system/agent-bundle` trả thêm `controller_url` nếu cấu hình. Agent gửi tối đa 32 IP qua `addresses` khi đăng ký và gửi heartbeat. Controller công bố danh sách qua `agent_capabilities.addresses` và `node_status`. `ip_address` có thể rỗng khi chờ Agent. IP đã nhập theo API cũ vẫn được giữ. Tạo lại lệnh cho máy tự nhận diện sẽ thu hồi mã chờ trước đó. API liệt kê và thu hồi mã không trả lại bí mật.

`PATCH /api/v1/nodes/{node_id}` với `lb_role=lb_backend` nhận `lb_backend_ip` thuộc danh sách IP của máy và `lb_backend_port` từ 1 đến 65535. Địa chỉ nhận tải được giữ cố định cho đến khi người vận hành thay đổi hoặc đưa máy khỏi nhóm. Máy dùng Agent cũ có thể dùng IP đã đăng ký.
