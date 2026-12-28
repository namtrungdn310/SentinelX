# SentinelX — Cài đặt & Vận hành Linux Agent (`systemd`)

Hướng dẫn triển khai Agent trên máy Linux thật / VM (Ubuntu 22.04/24.04, Debian 12) bằng `deploy/agent/manage.py`.

Sau khi cài, ONLINE xác nhận heartbeat. Qua API máy chủ, kiểm tra riêng
resource/capture/firewall readiness; capture cần đúng interface và NET_RAW,
firewall cần mode nftables và NET_ADMIN. `manage.py check` kiểm tra cấu hình/cài đặt,
không thay thế kiểm chứng service thật hoặc packet capture dưới systemd.
CPU/RAM/disk hiện chỉ cảnh báo; restart service/xóa cache không được quảng bá.
Hai laptop Windows + Ubuntu dùng hướng dẫn [Level 2](LEVEL2_RUNBOOK.md).

---

## Thêm máy từ dashboard

Quản trị viên đặt `SENTINELX_AGENT_CONTROLLER_URL` trên Controller bằng địa chỉ LAN hoặc Tailscale mà máy Linux truy cập được. Ví dụ `http://100.64.0.10:8000`. Kiểm tra các gói cần thiết ở phần dưới và dùng kênh quản trị tin cậy.

Trong **Tổng quan → Máy chủ → Thêm máy chủ**, để trống tên nếu muốn dùng hostname. Chọn **Tạo lệnh cài đặt**, xem tùy chọn thu thập mạng và tường lửa, rồi sao chép lệnh vào terminal Linux của máy mới. Lệnh kiểm tra SHA-256 và đăng ký dịch vụ systemd. Lệnh chứa mã dùng một lần có hạn một giờ và có thể lưu trong lịch sử shell. Nếu cần cấp lại, mở chi tiết máy đang chờ thay vì tạo máy khác.

Kiểm tra thông tin Agent báo về. Khi cần nhận tải, vào **Cân bằng tải**, chọn IP mà LB truy cập được và cổng HTTP của ứng dụng. Không dùng địa chỉ NAT trùng giữa các laptop. Nếu IP dịch vụ đổi, đưa máy khỏi nhóm rồi chọn lại IP.

## 1. Self-Service Bundle

Controller build sẵn gói Agent (bằng `scripts/build_agent_bundle.py`) và phục vụ trực tiếp qua:
- Metadata: `GET /api/v1/system/agent-bundle`
- Tải gói: `GET /api/v1/system/agent-bundle/download`

Để tạo gói thủ công trên máy phát triển, chạy lệnh sau.

```bash
uv run python scripts/build_agent_bundle.py --output dist/agent-bundle
```

---

## 2. Yêu cầu hệ thống trên node Linux

- `sudo`, `curl`, `tar`, `sha256sum`, `python3`, `systemd`, `uv` (đặt trong `/usr/local/bin/uv` hoặc truyền `--uv /path/to/uv`).
- Thu thập mạng (M2, opt-in): gói `libpcap0.8` (`sudo apt install -y libpcap0.8`).
- Phòng thủ `nftables` (M7, opt-in): gói `nftables` (`sudo apt install -y nftables`).

---

## 3. Cài đặt, Enroll & Khởi chạy

```bash
# 1. Tải & giải nén bundle (xem SHA-256 trên Dashboard)
curl -fSLo sentinelx-agent.tar.gz "http://<CONTROLLER_IP>:8000/api/v1/system/agent-bundle/download"
tar -xzf sentinelx-agent.tar.gz && cd sentinelx-agent-*

# 2. Cài đặt dịch vụ systemd (mặc định Safe Mode: simulated, không capture)
sudo python3 manage.py install \
  --controller-url http://<CONTROLLER_IP>:8000 \
  --node-id <NODE_UUID> \
  --enable-capture \
  --network-interface <IFACE> \
  --enable-defense \
  --uv "$(command -v uv)" --no-start

# 3. Enroll một lần bằng enrollment_token (không lưu token vào env dài hạn)
sudo python3 manage.py enroll

# 4. Khởi động service
sudo python3 manage.py restart
```

Các flag quản lý quyền tách rời (nếu muốn bật sau khi cài):
- Capture (`CAP_NET_RAW`): `sudo python3 manage.py capture-permissions --enable --interface <IFACE>`
- Defense (`CAP_NET_ADMIN` + `nftables`): `sudo python3 manage.py defense-permissions --enable`
- Bảo vệ IP quản trị trong `/etc/sentinelx-agent/agent.yaml` (`agent.protected_cidrs`) trước khi bật defense.

---

## 4. Cập nhật, Rollback & Gỡ cài đặt

```bash
sudo python3 manage.py status
sudo python3 manage.py update       # Giữ nguyên config & identity
sudo python3 manage.py rollback     # Quay về bản release trước
sudo python3 manage.py uninstall    # Gỡ service (tùy chọn giữ state/config)
```

---

## 5. Kiểm tra vận hành & Debug

### Nhịp cập nhật trên Dashboard

Bản cài mới qua `manage.py install` đặt `telemetry_interval_seconds: 5` và
`telemetry_batch_size: 1`. Controller có thể đổi chu kỳ đo theo cấu hình dự án.
Agent tính CPU từ chênh lệch bộ đếm giữa hai lần thu thập rồi gửi từng mẫu.
Máy nhàn rỗi vẫn có thể báo 0%. Khi đường truyền gián đoạn, mẫu giữ trong bộ đệm
có thể đến sát nhau sau khi kết nối lại.

`manage.py update` giữ cấu hình cũ. Với máy đã cài, có thể đặt
`SENTINELX_TELEMETRY_BATCH_SIZE=1` trong phần `[Service]` bằng dòng
`Environment=SENTINELX_TELEMETRY_BATCH_SIZE=1` trong tệp bổ sung của systemd
`/etc/systemd/system/sentinelx-agent.service.d/stream.conf`. Sau khi sửa,
chạy `sudo systemctl daemon-reload` và `sudo systemctl restart sentinelx-agent`.

Ở trang Tổng quan, đối chiếu cột **Mẫu cuối** với `observed_at` của từng máy.
Sau 30 giây không có mẫu mới, bảng đánh dấu mẫu cũ và loại số liệu đó khỏi
tổng tài nguyên. CPU được tính theo số vCPU, RAM theo dung lượng từng máy.
RX và TX chia số byte của kỳ đo cho số giây giữa hai mẫu. Tốc độ yêu cầu
cần hai lần đọc bộ đếm của bộ cân bằng tải kể từ khi mở trang.

```bash
sudo systemctl status sentinelx-agent
sudo journalctl -u sentinelx-agent -n 100 --no-pager
sudo nft list table inet sentinelx
```

Ghi chú kỹ thuật:
- Chạy kiểm thử vòng đời systemd tự động trên máy Linux lab bằng `sudo python3 scripts/test_agent_systemd.py`.
- Để chạy nhanh trong môi trường dev (không systemd), dùng biến môi trường **phẳng** `SENTINELX_*`: `SENTINELX_CONTROLLER_URL`, `SENTINELX_NODE_ID`, `SENTINELX_ENROLLMENT_TOKEN`, `SENTINELX_NETWORK_CAPTURE_ENABLED`, `SENTINELX_NETWORK_INTERFACE`, `SENTINELX_DEFENSE_EXECUTOR_TYPE`.
