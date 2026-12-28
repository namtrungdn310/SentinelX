# SentinelX — Bảo mật & Cơ chế an toàn (Safety Guardrails)

Nguyên tắc cốt lõi: **Controller ra quyết định → Agent xác thực an toàn cục bộ → Thực thi giới hạn quyền (least privilege)**.

---

## 1. Defense-in-Depth (Kiểm soát chặn IP đa lớp)

1. **Tầng Controller (`PolicyEngine`)**:
   - Đánh giá stateless, ghi audit snapshot vào `policy_decisions` và cooldown bền vững vào `policy_execution_state` (có row lock trên PostgreSQL).
   - Từ chối chặn các địa chỉ trong `ip_whitelist` của project, `protected_cidrs` của Controller, IP của chính node đích, địa chỉ Controller, loopback/multicast/link-local/unspecified.
   - Bắt buộc `duration_seconds` nằm trong `1..86400` (không cho phép chặn vĩnh viễn).
2. **Tầng Agent (`LocalSafetyValidator`)**:
   - Từ chối lệnh hết hạn (`expires_at <= now`), lệch tương lai > 300s, hoặc vòng đời lệnh > 3600s.
   - Kiểm tra lại độc lập trên máy đích: loopback, IP local interface (`psutil.net_if_addrs()`), địa chỉ Controller (kể cả DNS resolve), `protected_cidrs` cục bộ.
   - Riêng lệnh `UNBLOCK_IP_NFTABLES` luôn được phép chạy để khôi phục kết nối kể cả khi IP được thêm vào `protected_cidrs` sau đó.
   - Mặc định nhận `BLOCK_IP_NFTABLES`, `UNBLOCK_IP_NFTABLES`, `ALERT_ONLY`. Hai lệnh Level 2 bên dưới cần bật riêng trên Agent và dịch vụ.
3. **Tầng Executor (`NftablesDefenseExecutor`)**:
   - Chỉ thao tác trong bảng riêng `table inet sentinelx` (hook `input` hoặc `forward` cấu hình được).
   - Mỗi phần tử chặn gắn timeout hữu hạn và comment chứa UUID của `defense_action` sở hữu → lệnh gỡ chặn chỉ xóa đúng rule do SentinelX tạo, không đụng rule hệ thống khác.
   - Mặc định Agent chạy chế độ **`simulated`** (Safe Mode) nếu không bật `--enable-defense` / `SENTINELX_DEFENSE_EXECUTOR_TYPE=nftables`.

---

## 2. Nguyên tắc đặc quyền tối thiểu (Least Privilege)

- **Linux systemd (`deploy/agent/manage.py`)**:
  - Agent chạy dưới user không phải root (`sentinelx-agent`).
  - Thu thập mạng (M2) là opt-in: chỉ cấp **`CAP_NET_RAW`** qua drop-in `50-sentinelx-network.conf`.
  - Phòng thủ `nftables` (M7) là opt-in: chỉ cấp **`CAP_NET_ADMIN`** qua drop-in `60-sentinelx-defense.conf`.
- **Docker Level 1 Lab (`compose.yaml` + `Dockerfile.agent`)**:
  - Agent container drop toàn bộ cap (`cap_drop: [ALL]`), dùng `setpriv` hạ xuống UID `10001:10001`, chỉ giữ `NET_RAW` + `NET_ADMIN` trong ambient/bounding set.
- **Quyền riêng tư mạng**:
  - Agent chỉ trích xuất metadata header TCP/UDP/IP và tổng hợp thành `NetworkFeature` window; **không ghi hay truyền raw PCAP hoặc payload ứng dụng**.

---

## 3. Command Protocol v2 Reliability & Fencing

- Mỗi lệnh cấp xuống Agent qua heartbeat đều có `leased_until`, `attempts` và `delivery_token`.
- Controller từ chối ACK có `delivery_token` cũ/sai để chống split-brain hoặc duplicate execution.
- Agent lưu receipt vào SQLite journal cục bộ (`commands.sqlite3`) để đảm bảo idempotent khi mất mạng và Controller giao lại lệnh.
- Executor `simulated` và `noop` không được phép trả trạng thái `APPLIED` (bắt buộc trả `SIMULATED` hoặc `SKIPPED`).

---

## 4. Trust Boundaries hiện tại (Trước Phase 2 / M9)

Service Agent không chạy root, chỉ có capability mạng được bật rõ ràng và
`ProtectKernelTunables=yes`. Vì thế không quảng bá restart systemd hoặc ghi
`/proc/sys/vm/drop_caches`. CPU/RAM/disk mặc định chỉ cảnh báo. Migration `0012`
tắt các policy legacy `RESTART_SERVICE`, `CLEAR_OS_CACHE`, `ADAPTIVE`; operator đổi
chúng sang `ALERT_ONLY` và bật lại nếu cần. Lịch sử quyết định/lệnh được giữ nguyên.
Không suy luận rằng xóa page cache sẽ giải phóng allocation RAM của ứng dụng.

### Tự phục hồi dịch vụ demo Level 2

Agent Linux dùng nftables chỉ quảng bá hai lệnh khi bật `SENTINELX_WORKLOAD_RECOVERY`, có cgroup và socket của `sentinelx-demo-workload.service`. API từ chối tạo thủ công hai lệnh này. Controller chỉ cho phép đúng loại sự cố, đúng dịch vụ, ba mẫu liên tiếp và Agent hỗ trợ. Khi thiếu bằng chứng, hệ thống chỉ cảnh báo. Controller chấp nhận mẫu mới tối đa 15 giây và đồng hồ VM đi trước tối đa 10 giây. Lệnh hết hạn sau tối đa 20 giây.

Dịch vụ xác minh UID `sentinelx-agent` bằng `SO_PEERCRED` qua socket Unix trong thư mục runtime do systemd quản lý. Mẫu phải thuộc tác vụ đang chạy và có tuổi từ 0 đến 20 giây trên đồng hồ của chính VM. Không có đường HTTP để gọi hai thao tác này.

- `RESTART_WORKLOAD` chỉ áp dụng khi dịch vụ chiếm phần lớn CPU theo điều kiện của chính sách và đang xuất báo cáo. Dịch vụ tự thoát, systemd khởi động lại. Báo cáo đang chạy và tệp tạm sẽ mất. Có thể gián đoạn yêu cầu trên máy này trong lúc khởi động.
- `CLEAR_APP_CACHE` yêu cầu RAM dịch vụ còn từ 85% của `memory.high` và đang nạp danh mục. Ứng dụng hủy tác vụ nạp, đóng các vùng nhớ của danh mục. Không tác động bộ nhớ đệm hệ điều hành.
- Agent kiểm tra lại PID, trạng thái tác vụ và HTTP health. Với RAM, Agent còn kiểm tra số trang và mức dùng bộ nhớ sau xử lý. Không cấp quyền sudo cho Agent.

| Luồng | Cơ chế hiện tại | Lưu ý vận hành |
|---|---|---|
| Agent → Controller | One-time `enrollment_token` → `(node_id, agent_id)` + `delivery_token` | Không lưu token vào config dài hạn sau khi enroll |
| Controller → Load Balancer | Shared secret `SENTINELX_LB_ADMIN_TOKEN` (Bearer header) | Đổi khỏi giá trị dev khi triển khai ngoài local |
| Dashboard Login | Demo client-side gate (`localStorage`: `admin@sentinelx.com` / `P@ssw0rd`) | Controller operator API chưa có JWT/RBAC server-side; chỉ đặt trong mạng quản trị tin cậy (LAN / Tailscale) |
