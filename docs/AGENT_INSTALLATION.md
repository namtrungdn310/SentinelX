# SentinelX — Cài đặt & Vận hành Linux Agent (`systemd`)

Hướng dẫn triển khai Agent trên máy Linux thật / VM (Ubuntu 22.04/24.04, Debian 12) bằng `deploy/agent/manage.py`.

Sau khi cài, ONLINE xác nhận heartbeat. Trong chi tiết máy chủ, kiểm tra riêng
resource/capture/firewall readiness; capture cần đúng interface và NET_RAW,
firewall cần mode nftables và NET_ADMIN. `manage.py check` kiểm tra cấu hình/cài đặt,
không thay thế kiểm chứng service thật hoặc packet capture dưới systemd.
CPU/RAM/disk hiện chỉ cảnh báo; restart service/xóa cache không được quảng bá.
Hai laptop Windows + Ubuntu dùng hướng dẫn [Level 2](LEVEL2_RUNBOOK.md).

---

## 1. Self-Service Bundle (Khuyến nghị)

Controller build sẵn gói Agent (bằng `scripts/build_agent_bundle.py`) và phục vụ trực tiếp qua:
- Metadata: `GET /api/v1/system/agent-bundle`
- Tải gói: `GET /api/v1/system/agent-bundle/download`

Trên Dashboard, vào **Thêm máy chủ → tab "Cài chuẩn Linux (systemd)"** để lấy lệnh copy-paste đã điền sẵn `controller-url`, `node-id`, SHA-256 checksum, và tùy chọn bật capture/defense.

Hoặc build thủ công trên máy dev:

```bash
uv run python scripts/build_agent_bundle.py --output dist/agent-bundle
```

---

## 2. Yêu cầu hệ thống trên node Linux

- `python3`, `systemd`, `uv` (đặt trong `/usr/local/bin/uv` hoặc truyền `--uv /path/to/uv`).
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

```bash
sudo systemctl status sentinelx-agent
sudo journalctl -u sentinelx-agent -n 100 --no-pager
sudo nft list table inet sentinelx
```

Ghi chú kỹ thuật:
- Chạy kiểm thử vòng đời systemd tự động trên máy Linux lab bằng `sudo python3 scripts/test_agent_systemd.py`.
- Để chạy nhanh trong môi trường dev (không systemd), dùng biến môi trường **phẳng** `SENTINELX_*`: `SENTINELX_CONTROLLER_URL`, `SENTINELX_NODE_ID`, `SENTINELX_ENROLLMENT_TOKEN`, `SENTINELX_NETWORK_CAPTURE_ENABLED`, `SENTINELX_NETWORK_INTERFACE`, `SENTINELX_DEFENSE_EXECUTOR_TYPE`.
