# SentinelX — Database Schema (PostgreSQL 16)

Schema PostgreSQL sử dụng Alembic head **`0016_firewall_history`** (**15 bảng**).

> Controller sử dụng **duy nhất PostgreSQL**. Riêng Agent có 1 file SQLite cục bộ (`commands.sqlite3`) chỉ dùng làm receipt journal để đảm bảo idempotent khi nhận lại lệnh.

---

## 1. Sơ đồ quan hệ (ERD)

```mermaid
erDiagram
    projects ||--o{ nodes : contains
    projects ||--o{ incidents : scopes
    projects |o--o{ project_activity : scopes
    nodes |o--o{ project_activity : reports
    projects ||--o{ defense_policies : defines
    projects ||--o{ ip_whitelist : protects
    nodes ||--o{ agent_enrollments : enrolls
    nodes ||--o{ telemetry_metric_samples : reports
    nodes ||--o{ telemetry_network_windows : captures
    nodes ||--|| detection_node_state : tracks
    nodes ||--o{ detection_events : triggers
    nodes ||--o{ policy_decisions : records
    nodes ||--o{ policy_execution_state : throttles
    nodes ||--o{ defense_actions : executes
    incidents ||--o{ detection_events : aggregates
    incidents ||--o{ defense_actions : mitigates
    incidents ||--o{ recovery_actions : recovers
    defense_policies ||--o{ defense_actions : authorizes
    defense_actions ||--o{ recovery_actions : reverts
```

---

## 2. Danh mục 15 bảng

### Registry & LB Control Plane
1. **`projects`**: `id` (PK), `name` (unique), `description`, `lb_config` (JSONB), `lb_endpoint` (nullable unique, endpoint chuẩn hóa đang được project sở hữu), `created_at`, `updated_at`.
2. **`nodes`**: `id` (PK), `project_id` (FK), `hostname`, `display_name` (tên hiển thị tùy chọn, tối đa 60 ký tự), `ip_address` (nullable), `lb_backend_ip` (IP nhận tải đã chọn), `os_info`, `lb_role` (`standalone` | `lb_backend`), `lb_backend_port`, `lb_health_path`, `lb_admin_enabled` (desired drain state), `agent_version`, `agent_capabilities` (JSONB — addresses, hardware, runtime readiness và settings), `status`, `last_seen_at`, `created_at`, `updated_at`.
3. **`agent_enrollments`**: `id` (PK), `node_id` (FK), `enrollment_token` (unique), `status`, `agent_id`, `expires_at`, `enrolled_at`, `created_at`, `updated_at`.

### Telemetry
4. **`telemetry_metric_samples`**: `id` (PK), `node_id` (FK), `observed_at`, `received_at`, `cpu_usage_pct`, `memory_usage_pct`, `disk_usage_pct` (nullable), `network_rx_bytes` (nullable), `network_tx_bytes` (nullable); nullable `top_process_name`, `top_process_pid`, `top_process_cpu_percent`, `top_process_memory_percent`, `top_process_count`, `top_process_cgroup`. Unique `(node_id, observed_at)` để retry không nhân đôi mẫu.
5. **`telemetry_network_windows`**: Composite PK `(node_id, window_id)`, `window_start`, `window_end`, `received_at`, `interface`, `features` (JSONB), `omitted_packets`, `skipped_windows`.

### Detection & Incidents
6. **`detection_events`**: `id` (PK), `incident_id` (FK nullable), `node_id` (FK), `detector_name`, `severity`, `attacker_ip`, `confidence_score`, `details` (JSONB), `detected_at`.
7. **`detection_node_state`**: `node_id` (PK/FK), `state` (JSONB — trạng thái đếm mẫu liên tiếp & baseline theo node).
8. **`incidents`**: `id` (PK), `project_id` (FK), `node_id` (FK nullable), `title`, `status`, `severity`, `correlation_key`, `started_at`, `last_event_at`, `resolved_at`, `summary`.

### Policy, Defense & Recovery
9. **`defense_policies`**: `id` (PK), `project_id` (FK), `name`, `event_type`, `action_type`, `target_params` (JSONB), `is_auto_execute`, `cooldown_seconds`, `block_duration_seconds`, `enabled`, `priority`.
10. **`ip_whitelist`**: `id` (PK), `project_id` (FK), `ip_or_cidr`, `description`, `created_at`.
11. **`policy_decisions`**: `id` (PK), `node_id` (FK), `event_id` (String(36), không có FK), `created_at`, `snapshot` (JSONB — audit trail).
12. **`policy_execution_state`**: `key` (PK, hash scope node/policy/target), `node_id` (FK, index), `last_authorized_at` (cooldown bền vững xuyên restart/multi-worker).
13. **`defense_actions`**: `id` (PK), `incident_id` (FK nullable), `policy_id` (FK nullable), `node_id` (FK), `action_type`, `target_ip`, `command_payload` (JSONB), `status`, `agent_ack_at`, `error_message`, `created_at`, `expires_at`, `leased_until`, `delivery_token`, `attempts`, `applied_at`, `executed_at`, `effective_until`, `execution_metadata` (JSONB), `history_removed_at` (nullable).
14. **`recovery_actions`**: `id` (PK), `defense_action_id` (FK), `incident_id` (FK nullable), `node_id` (FK nullable), `command_id`, `reason`, `status`, `executed_at`, `attempts`, `next_retry_at`, `error_message`, `resolution_done`.

15. **`project_activity`** lưu loại sự kiện, thời điểm UTC và các trường hiển thị được chọn. Phạm vi được xác định qua `project_id` hoặc `node_id`. Khi xóa máy chủ, các dòng gắn với máy chủ đó cũng bị xóa.

---

## 3. Lịch sử Alembic Migrations

| Revision | Nội dung |
|---|---|
| `0001_f5_projects_and_nodes` | Bảng `projects`, `nodes` |
| `0002_f6_agent_enrollments` | Bảng `agent_enrollments` |
| `0003_f8_telemetry_metric_samples` | Bảng `telemetry_metric_samples` |
| `0004_m2_network_windows` / `0004_m3_detection_events` → `0005_merge_m2_m3` | Telemetry mạng & detection events |
| `0006_detection_state` | Bảng `detection_node_state` |
| `0007_m5_incidents_and_policies` | `incidents`, `defense_policies`, `ip_whitelist` |
| `0008_m6_defense_actions` | `defense_actions` |
| `0009_m8_recovery_actions` | `recovery_actions` |
| `0010_core_reliability` | Lease/token fencing, `policy_decisions`, `policy_execution_state`, `correlation_key`, `effective_until` |
| `0011_lb_control_plane` | `projects.lb_config`, `nodes.lb_role`, `lb_backend_port`, `lb_health_path` |
| `0012_level2_readiness` | Exclusive LB endpoint, durable drain, process metadata, metric deduplication/unique, `defense_actions.expires_at NOT NULL`, vô hiệu hóa policy cần quyền chưa hỗ trợ |
| `0013_project_activity` | Tạo bảng hoạt động và khôi phục các mốc đăng ký, sự cố, bảo vệ có thời gian đã lưu. Lịch sử chuyển trạng thái kết nối bắt đầu từ khi nâng cấp. |
| `0014_node_display_name` | Thêm `nodes.display_name` cho dashboard, giữ nguyên hostname và IP của tất cả máy hiện có. |
| `0015_agent_discovery` | Cho phép chờ Agent báo IP và lưu riêng IP nhận tải. Trước khi hạ phiên bản cần chuyển các IP còn trống và các IP nhận tải đã chọn sang cấu hình tương thích. |
| `0016_firewall_history` | Thêm `history_removed_at` để ẩn lệnh đã kết thúc khỏi lịch sử tường lửa, giữ kết quả thực thi để đối chiếu. |

`0012` giữ dòng có `id` lớn nhất khi dữ liệu cũ trùng `(node_id, observed_at)`;
backfill expiry thiếu bằng `created_at` để không kéo dài lệnh cũ. Sao lưu trước nâng cấp.
Nếu hai project đang bật cùng endpoint, migration dừng và rollback: tắt LB ở project
không sử dụng trước khi chạy lại. Khi LB dùng endpoint mặc định, truyền
`SENTINELX_DEFAULT_LB_URL` đúng vào tiến trình chạy Alembic.
Downgrade không phục hồi bản sao metric đã loại và không tự bật lại policy bị tắt.

---

## 4. Retention & Bảo trì

Chạy CLI dọn dẹp dữ liệu telemetry cũ khi cần:

```bash
uv run python -m sentinelx_controller.maintenance
```
