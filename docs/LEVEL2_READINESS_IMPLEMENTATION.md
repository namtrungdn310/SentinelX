# Level 2 readiness — implementation and verification

Authorized scope: all findings from the 25/12/2026 review. Working branch:
`fix/level2-demo-readiness`, base `afcdf2a`. No M9 or infrastructure additions.

- [x] Enforce one project per LB endpoint; retain endpoint claim until disabled runtime is cleared.
- [x] Validate LB updates before mutation; verify runtime owner and independent health/routable counts.
- [x] Persist drain, compare complete desired config, reconcile periodically after database commit.
- [x] Advertise only supported Agent actions; resource policies alert instead of claiming privileged recovery.
- [x] Report Agent resource/capture/executor operational readiness.
- [x] Persist process metadata, deduplicate retried samples, align expiry constraint via migration 0012.
- [x] Surface FE stale/poll/reconnect states without overlapping requests or changing the approved design.
- [x] Bound CPU/memory workloads, use process workers for multi-vCPU CPU stress, automatic cleanup.
- [x] Update two-laptop VMware/Tailscale runbook, preflight and acceptance evidence.
- [x] Run BE/FE quality gates, isolated PostgreSQL migrations/schema/concurrency and Linux enforcement lab.

Actual two-host VMware/Tailscale and systemd acceptance requires access to those
hosts. Local tests will be reported separately from those unperformed checks.

## Bàn giao ngày 25/12/2026

Đã triển khai trên `fix/level2-demo-readiness`, chưa commit/push/merge. Giữ stack
modular monolith và thiết kế dashboard đã duyệt; không thêm hạ tầng hoặc M9.

| Phần | Thay đổi và file chính |
|---|---|
| LB ownership | `projects/service.py`, `repository.py`, `models.py`, `common/utils/urls.py`: chuẩn hóa origin, unique endpoint, khóa hàng; project khác nhận 409. Claim chỉ nhường sau khi cleanup runtime thành công. |
| LB runtime | `sentinelx_lb/server.py`, `pool.py`, `health.py`: validate payload trước mutation, runtime owner, serialize admin writes, tách healthy/routable/drain; gộp probe chồng nhau để không đếm ngưỡng hai lần. |
| Reconcile | `projects/lb_coordinator.py`, `maintenance.py`: GET chỉ đọc, desired state commit trước HTTP, đối soát cả algorithm/backends/name/weight/health/drain; supervisor chạy độc lập browser khoảng 15 giây/cycle. |
| Agent | `daemon.py`, `network/runtime.py`, `defense/processor.py`, `contracts/agents.py`: báo riêng resource/capture/executor readiness, kiểm tra nftables khi worker bắt đầu; không đánh đồng heartbeat với chức năng vận hành. |
| Resource policy | `contracts/command_parameters.py`, `policy/service.py`, `EditPolicyModal.tsx`: CPU/RAM/disk alert-only; bỏ quảng bá/dispatch action thiếu quyền. Policy legacy bị tắt, lịch sử giữ nguyên. |
| Telemetry/DB | `telemetry/models.py`, `repository.py`, `service.py`, migration `0012_level2_readiness.py`: đủ sáu trường process qua REST; unique node/timestamp và ON CONFLICT; xử lý dữ liệu trùng cũ, backfill expiry rồi NOT NULL. |
| FE reliability | `LoadBalancerView.tsx`, `useWebSocket.ts`, `useInfrastructure.ts`, `NodeDetailModal.tsx`: poll tuần tự, hiển thị lỗi/lần đọc cuối/pending, bỏ xanh khi cũ; timeout pong/reconnect; REST bù project/metric/security state sau reconnect; capabilities cập nhật qua WS. |
| Installer | `agentInstall.ts`: lệnh bundle trong subshell `set -eu`, checksum/download/install lỗi thì không tiếp tục enroll/start. |
| Demo | `lab/backend/app.py`: process CPU nhiều vCPU, duration 1..60s, giới hạn worker/RAM/job, cleanup/reset; `deploy/lab/sentinelx-demo-workload.service`: workload không root, có giới hạn memory/tasks và cleanup process group. |
| Preflight | `scripts/level2_preflight.py`: kiểm tra TCP/HTTP, DB readiness, node/heartbeat, capture/firewall readiness, LB owner/routable; chỉ đọc, JSON và exit code dùng làm evidence. |

Các đường dẫn ngắn trong bảng tương đối với package/module tương ứng trong `src/`.
Chi tiết schema/API/safety/kiến trúc và ADR-0007 đã cập nhật cùng code.

## Kết quả kiểm chứng

| Kiểm tra | Kết quả |
|---|---|
| `uv run ruff check src tests scripts deploy lab` | PASS; migration mới cũng lint PASS riêng |
| `uv run mypy src tests` | PASS, 231 files |
| `uv run pytest -v` | **354 passed, 14 skipped**, 5 cảnh báo deprecation Starlette từ stack hiện có |
| Linux isolated `agent-check` | **12 passed**: enrollment/heartbeat, detection, 6 đường migration gồm từ 0011, command/kernel recovery và PostgreSQL row-lock/ownership concurrency |
| Linux isolated `capture-check` | **2 passed**: capture libpcap thực và suy giảm quyền; không ghi raw PCAP |
| PostgreSQL `alembic check` | **No new upgrade operations detected**, head `0012_level2_readiness` |
| FE `npm run lint`, `npm run test:ui`, `npm run build` | PASS; **37 render/API smoke + 1 WebSocket clock/socket scenario** |
| Workload lifecycle | PASS qua test process thật: từ chối tham số ngoài hạn, health không bị CPU job giữ, reset dừng worker, RAM tự kết thúc theo deadline |
| Agent bundle | Build thành công `dist/agent/sentinelx-agent-0.1.0-ab7801ab7c0e.tar.gz`, kèm checksum/metadata |

14 ca skipped ở lần chạy local là các ca opt-in cần Linux/PostgreSQL/capability;
đã chạy đủ bằng hai test service 12 + 2 nêu trên. QA dùng project riêng
`sentinelx-level2-ready-qa`, không mở host port hay chạm firewall/DB demo hiện hữu.
Các container/network/volume QA được dọn sau khi kiểm chứng. Hướng dẫn chạy lại ở
[DEVELOPMENT.md](DEVELOPMENT.md).

Các ca hồi quy có thêm bằng chứng: invalid LB update không đổi algorithm/pool;
GET không nhận owner; owner thứ hai bị từ chối; config health mất được phục hồi
và drain được giữ; metric replay không nhân sample/detection; process metadata
đọc lại đủ; Agent ONLINE vẫn có thể capture degraded; thiếu pong tự đóng/reconnect.
Migration từ 0011 kiểm tra giữ bản metric mới nhất, expiry backfill, disable policy
legacy, canonical endpoint, schema check và vòng downgrade/upgrade.

## Việc cần làm khi đưa lên hai máy của nhóm

1. Sao lưu DB, xử lý project LB trùng endpoint nếu có, đặt token LB riêng và default
   URL đúng từ ngữ cảnh container, nâng schema lên `0012` trước khi chạy code mới.
2. Cài bundle mới ở hai VM; xác nhận readiness của từng chức năng và service thật.
   Chỉnh policy resource legacy về alert-only rồi bật lại nếu muốn dùng.
3. Theo [LEVEL2_RUNBOOK.md](LEVEL2_RUNBOOK.md): unique VM/Tailscale/Agent identity,
   NTP, TCP preflight từ từng vị trí, systemd workload, mất/restart dịch vụ,
   health ejection, block/TTL, 5G và thu thập ID/log tương ứng.

Chưa truy cập VMware, Ubuntu B hay tailnet của nhóm nên **chưa đánh dấu nghiệm thu
Level 2 thực địa**. Unit systemd mới được cung cấp và rà soát cấu hình; còn cần
chạy trên VM. Không có browser session kết nối để kiểm tra tương tác trực tiếp;
FE được xác minh qua build, render/API smoke và harness WebSocket. M9/operator
auth vẫn chưa triển khai, API chỉ dành cho mạng quản trị tin cậy ở giai đoạn này.
