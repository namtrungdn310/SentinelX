# SentinelX — Kế hoạch Triển khai Mức 2 Chi tiết (2 Laptop + VMware Linked Clone + Tailscale)

Tài liệu này là **runbook từng bước một** dành riêng cho mô hình 2 thành viên PBL4, tận dụng máy ảo `Ubuntu 24.04` sẵn có trên **VMware Workstation Pro** mà **tuyệt đối không làm ảnh hưởng** tới các máy ảo lab môn Điện toán đám mây (`Ubuntu 24.04`, `Server2K12-DNS`, `Windows8-DomainLab`).

Cấu hình hai máy đã xác nhận: **Laptop A Windows**, **Laptop B Ubuntu**, cả hai
có VMware. Mỗi laptop chạy một Ubuntu VM dành riêng cho SentinelX. Control plane
ở Docker trên A, LB chạy native trên A; Agent và backend chạy native/systemd trong
hai VM. Không cài Linux Agent vào Windows host. Đây vẫn là demo trong mạng quản trị,
chưa có server-side operator JWT/RBAC của M9.

> **Nguyên tắc thực hiện:** Làm cuốn chiếu **từng bước (Step-by-Step)** — kiểm tra **PASS** tiêu chí của bước hiện tại rồi mới sang bước kế tiếp.

---

## 1. Phân vai & Kiến trúc Mạng Mức 2

```text
                ┌──────────────────────────────────────────┐
                │   Wi-Fi Nhà / Hotspot 5G iPhone / LAN    │
                └──────────┬────────────────────┬──────────┘
                           │ (Tailscale Mesh)   │ (Tailscale Mesh)
                           ▼                    ▼
┌────────────────────────────────────┐    ┌────────────────────────────────────┐
│ LAPTOP A (Máy của bạn - Windows)   │    │ LAPTOP B (Máy bạn cùng nhóm)       │
│ Tailscale IP: <TS_LAPTOP_A>        │    │                                    │
│                                    │    │  ┌──────────────────────────────┐  │
│  [Docker --profile core]           │    │  │ VM: SentinelX-Node02 (NAT)   │  │
│   ├── postgres_db (:5432)          │    │  │ Linked Clone Ubuntu 24.04    │  │
│   ├── sentinelx_controller (:8000) │◄───┼──┤ Tailscale IP: <TS_VM_02>     │  │
│   └── sentinelx_dashboard (:5174)  │    │  │ ├── Web Workload (:8080)     │  │
│                                    │    │  │ └── sentinelx-agent (systemd)│  │
│  [Host Windows Process]            │    │  └──────────────────────────────┘  │
│   └── sentinelx_lb (:8080) ────────┼────┼──► HTTP Proxy + /health            │
│                                    │    └────────────────────────────────────┘
│  ┌──────────────────────────────┐  │
│  │ VM: SentinelX-Node01 (NAT)   │  │
│  │ Linked Clone Ubuntu 24.04    │  │
│  │ Tailscale IP: <TS_VM_01>     │  │
│  │ ├── Web Workload (:8080)     │  │
│  │ └── sentinelx-agent (systemd)│  │
│  └──────────────────────────────┘  │
└────────────────────────────────────┘
```

### Tại sao chọn kiến trúc này?
1. **Bảo toàn 100% lab Điện toán đám mây**: Chỉ clone từ snapshot `new` của `Ubuntu 24.04` (đang *Powered off*) bằng **Linked Clone**; giữ nguyên `Server2K12-DNS` và `Windows8-DomainLab`.
2. **Tương thích 5G Hotspot iPhone & Wi-Fi trường**: Giữ card VMware ở chế độ **`NAT`** kết hợp **`Tailscale`** (`100.x.y.z`) để các máy giữ IP cố định, không gặp lỗi DHCP Bridged trên iPhone Hotspot hay Client Isolation ở giảng đường.
3. **Tách Control Plane & LB tối ưu cho multi-host**:
   - Postgres + Controller + Dashboard chạy bằng Docker (`--profile core`), giữ nguyên endpoint tải **Agent Bundle tự động** (`/api/v1/system/agent-bundle/download`) và Nginx SPA (`:5174`).
   - Load Balancer (`sentinelx_lb`) chạy trực tiếp trên Windows Laptop A (`0.0.0.0:8080`) để đi thẳng qua card Tailscale của Windows tới `http://<TS_VM_01>:8080` và `http://<TS_VM_02>:8080`.

---

## 2. Checklist Bảng Ghi IP Thực tế (Điền khi triển khai)

| Thành phần | Máy vật lý / VM | Tên máy / Ghi chú | Tailscale IP (`100.x.y.z`) | Cổng sử dụng |
|---|---|---|---|---|
| **Control Plane + LB** | Laptop A (Windows) | Chạy Docker `core` + `sentinelx_lb` | `TS_LAPTOP_A = ___________` | `8000`, `5174`, `8080` |
| **Worker Node 1** | VM `SentinelX-Node01` (Laptop A) | Linked Clone từ `Ubuntu 24.04` | `TS_VM_01 = ______________` | `8080` (Web app) |
| **Worker Node 2** | VM `SentinelX-Node02` (Laptop B) | Linked Clone Ubuntu trên Laptop B | `TS_VM_02 = ______________` | `8080` (Web app) |
| **Máy tạo tải** | Laptop B (Ubuntu host) | Không dùng cùng IP với Controller/LB | `TS_LAPTOP_B = __________` | Outbound tới VM |

---

## 3. Lộ trình Triển khai Từng Bước Một (7 Bước)

### Bước 1 — Tạo Linked Clone an toàn trên VMware (Laptop A & Laptop B)
- **Thao tác**:
  1. Kiểm tra `Ubuntu 24.04` đang ở trạng thái *Powered off* (không chạm `Server2K12-DNS`, `Windows8-DomainLab`).
  2. Trên Laptop A: chuột phải `Ubuntu 24.04` → **Manage → Clone** → chọn snapshot `new` → **Create a linked clone** → đặt tên **`SentinelX-Node01`**.
  3. Chỉnh RAM xuống `2 GB` (khuyến nghị để chạy nhẹ song song với Docker trên Laptop A), giữ nguyên **Network Adapter = NAT**.
  4. Trên Laptop B: làm tương tự tạo **`SentinelX-Node02`**.
  5. Clone **trước khi** đăng nhập Tailscale/enroll Agent. Hai VM phải có MAC,
     hostname, machine-id và Tailscale identity riêng. Không sao chép
     `/var/lib/sentinelx-agent`, `identity.json`, `commands.sqlite3` hoặc trạng thái
     Tailscale từ một node đã chạy. Nếu clone từ VM đã enroll, provision identity mới
     theo quy trình của Tailscale/Agent; không chỉ sửa hostname. Kiểm tra không có hai
     node cùng Tailscale IP trước khi bật defense.
  5. Bật nguồn 2 VM clone, kiểm tra có Internet bình thường.
- **Tiêu chí PASS Bước 1**: Cả `SentinelX-Node01` và `SentinelX-Node02` boot lên Ubuntu thành công, `ping -c 2 1.1.1.1` thông, 3 máy lab cũ vẫn nguyên trạng.

### Bước 2 — Thiết lập mạng Mesh Tailscale & Mở Firewall Windows Laptop A
- **Thao tác**:
  1. Cài **Tailscale** trên **Laptop A Windows**, **Laptop B Ubuntu host**, **`SentinelX-Node01`**, và **`SentinelX-Node02`**, cùng tailnet được phép quản trị.
  2. Lấy IP Tailscale (`tailscale ip -4` trên Linux, icon Tailscale trên Windows) và ghi vào bảng ở Mục 2 (`TS_LAPTOP_A`, `TS_VM_01`, `TS_VM_02`).
  3. Trên **Windows Defender Firewall** của Laptop A: mở Inbound TCP port **`8000`**, **`8080`**, **`5174`** (hoặc cấu hình rule cho phép interface Tailscale).
- **Tiêu chí PASS Bước 2**: Tailscale không trùng identity/IP. Sau khi dịch vụ chạy,
  kiểm tra TCP/HTTP bằng preflight ở Mục 4 từ từng máy; ping chỉ là chẩn đoán phụ,
  không chứng minh cổng API/backend đã thông. Giới hạn Windows Firewall, Ubuntu
  firewall và tailnet ACL vào đúng các máy lab; không public API ra Internet.

### Bước 3 — Khởi động Control Plane & Load Balancer trên Laptop A (Chuyển từ Lab Mức 1 sang Mức 2)
- **Thao tác**:
  1. Dừng cụm lab Mức 1 đang chiếm cổng `8080` và tách dữ liệu lab cũ:
     ```powershell
     docker compose --profile lab down
     ```
  2. Bật cụm Control Plane (`postgres_db` + `sentinelx_controller` + `sentinelx_dashboard`), trỏ `SENTINELX_DEFAULT_LB_URL` về LB chạy trên Windows host:
     ```powershell
     $env:SENTINELX_DEFAULT_LB_URL = "http://host.docker.internal:8080"
     docker compose --profile core up -d --build
     ```
  3. Tại một terminal PowerShell khác ở gốc repo trên Laptop A, khởi động **Load Balancer** chế độ động (để Dashboard đồng bộ pool VM thật):
     ```powershell
     $env:SENTINELX_LB_HOST = "0.0.0.0"
     $env:SENTINELX_LB_PORT = "8080"
     $env:SENTINELX_LB_BACKENDS = ""
     $env:SENTINELX_LB_ALGORITHM = "round_robin"
     $env:SENTINELX_LB_HEALTH_CHECK__ENABLED = "true"
     $env:SENTINELX_LB_HEALTH_CHECK__PATH = "/health"
     $env:SENTINELX_LB_HEALTH_CHECK__INTERVAL_SECONDS = "3.0"
     $env:SENTINELX_LB_ADMIN_TOKEN = "<LB_ADMIN_TOKEN giống giá trị đã đặt trong .env của Controller>"
     uv run python -m sentinelx_lb.main
     ```
- **Tiêu chí PASS Bước 3**:
  - Truy cập `http://localhost:5174` trên Laptop A và `http://<TS_LAPTOP_A>:5174` trên Laptop B đều mở được Dashboard xanh `"Đã kết nối"`.
  - Từ terminal trong `SentinelX-Node01` / `SentinelX-Node02`, chạy `curl -fsS http://<TS_LAPTOP_A>:8000/api/v1/system/agent-bundle` trả về `"available": true`.

### Bước 4 — Bật Web Workload (Ứng dụng khách hàng mẫu) trên 2 VM Ubuntu
- **Thao tác**:
  1. Cài công cụ nền tảng trên cả `SentinelX-Node01` và `SentinelX-Node02`:
     ```bash
     sudo apt-get update && sudo apt-get install -y curl python3 python3-venv libpcap0.8 nftables
     curl -LsSf https://astral.sh/uv/install.sh | sh
     export PATH="$HOME/.local/bin:$PATH"
     ```
  2. Chạy web app mẫu [lab/backend/app.py](../lab/backend/app.py) ở cổng `8080`;
     dùng unit [sentinelx-demo-workload.service](../deploy/lab/sentinelx-demo-workload.service)
     theo Mục 4 để stop/start và dọn process con có thể lặp lại:
     - Chép file `lab/backend/app.py` sang `/opt/demo-webapp/app.py` trên mỗi VM.
     - Tạo venv nhỏ chỉ cài `aiohttp` rồi chạy:
       - Trên `SentinelX-Node01`: `NODE_NAME=vm-node-01 PORT=8080 python app.py`
       - Trên `SentinelX-Node02`: `NODE_NAME=vm-node-02 PORT=8080 python app.py`
- **Tiêu chí PASS Bước 4**: Từ Laptop A chạy `curl http://<TS_VM_01>:8080/health` và `curl http://<TS_VM_02>:8080/health` đều trả về `{"status": "healthy", ...}`.

### Bước 5 — Đăng ký Node trên Dashboard & Cài `sentinelx-agent` qua Bundle Self-Service
- **Thao tác**:
  1. Trên Dashboard (`http://localhost:5174`), tạo **Project** mới (ví dụ: `PBL4 Multi-Host Demo`).
  2. Bấm **+ Thêm máy chủ** lần lượt cho 2 VM (sửa ô **Controller URL** thành `http://<TS_LAPTOP_A>:8000`):
     - Máy 1: Hostname = `vm-node-01`, Địa chỉ IP = `<TS_VM_01>`
     - Máy 2: Hostname = `vm-node-02`, Địa chỉ IP = `<TS_VM_02>`
  3. Tại Bước 2 của modal (tab **Cài chuẩn Linux (systemd)**), copy đoạn lệnh tải bundle + kiểm tra `sha256sum -c -` + `sudo python3 manage.py install ...` chạy trên từng VM; sau đó chạy `sudo python3 manage.py enroll` và dán token 1 lần từ Dashboard.
  4. Cấu hình `/etc/sentinelx-agent/agent.yaml` trên mỗi VM trước khi chạy thật:
     - Kiểm tra tên card mạng Tailscale/NAT bằng `ip -br link` (thường để bắt gói tin LAN/Tailscale chọn `tailscale0` cho traffic qua Tailscale hoặc interface thực tế nhận attack).
     - Điền `protected_cidrs: ["<TS_LAPTOP_A>/32", "127.0.0.0/8"]` (**bắt buộc** để không tự khóa Control Plane/LB).
     - Bật `network_capture_enabled: true` và `defense_executor_type: nftables`.
  5. Cấp capability tối thiểu & khởi động:
     ```bash
     sudo python3 manage.py capture-permissions --enable
     sudo python3 manage.py defense-permissions --enable
     sudo python3 manage.py check
     sudo python3 manage.py restart
     sudo python3 manage.py status
     ```
- **Tiêu chí PASS Bước 5**: Cả hai node ONLINE, đúng hardware riêng, có metric mới;
  resource/capture/firewall báo ready nếu đã bật. Capture disabled/degraded không
  được coi là đã nghiệm thu M2 chỉ vì heartbeat vẫn chạy. Đồng bộ giờ qua NTP:
  `timedatectl status` trong cả hai VM và Ubuntu host, `w32tm /query /status` trên A.

### Bước 6 — Kích hoạt Load Balancer Pool & Chính sách Bảo vệ từ Dashboard
- **Thao tác**:
  1. Vào mục **Cân bằng tải** của Project → bật Load Balancer (đặt Endpoint `http://host.docker.internal:8080` hoặc giữ mặc định nếu đã set `SENTINELX_DEFAULT_LB_URL`), chọn thuật toán `Round Robin`, health path `/health`.
  2. Chọn thêm `vm-node-01` (port `8080`) và `vm-node-02` (port `8080`) vào Pool.
  3. Vào mục **Chính sách bảo vệ**:
     - Thêm `<TS_LAPTOP_A>/32` vào **Danh sách an toàn (Whitelist)**.
     - Bật các chính sách cần demo (ví dụ phát hiện quá tải CPU/RAM, SYN Flood / Port Scan).
     - CPU/RAM/disk dùng `ALERT_ONLY`. Policy legacy đặc quyền bị tắt khi nâng cấp
       `0012`: chỉnh về alert-only và bật lại trước demo. Không nâng Agent lên root.
     - Một LB endpoint chỉ bật ở **một project**. Project khác dùng LB instance khác.
       Tắt LB phải sync dọn pool thành công mới nhường endpoint; không bật nhiều
       project lần lượt để thay pool của cùng một proxy.
- **Tiêu chí PASS Bước 6**: Gọi nhiều lần `curl http://<TS_LAPTOP_A>:8080/` từ Laptop B hoặc Laptop A thấy response luân phiên `vm-node-01` ↔ `vm-node-02`; trang **Cân bằng tải** hiển thị 2 backend khỏe mạnh và tăng số request thực tế.

### Bước 7 — Chạy Bộ Kịch bản Nghiệm thu Mức 2 & Thu thập Bằng chứng Báo cáo
Thực hiện lần lượt 4 kịch bản và chụp ảnh/lưu log đưa vào báo cáo:
1. **CPU Overload trên 1 VM thật**: gọi `POST http://<TS_VM_01>:8080/stress/cpu?duration=25&workers=2` nếu VM có 2 vCPU. HTTP 202 khởi động job, không phải bằng chứng đã vượt ngưỡng. Kiểm tra `/stress/status`, telemetry thật và detection event; VM02 giữ tải nền. Ba mẫu cadence 5 giây trải 10 giây; thời gian thấy trên UI còn phụ thuộc batch/heartbeat.
2. **LB Health Check Ejection & Recovery**: tắt web `:8080` trên `SentinelX-Node02` → sau 3 probe lỗi LB tự loại `vm-node-02` và 100% request vẫn trả `200 OK` qua `vm-node-01`; bật lại web trên `SentinelX-Node02` → sau 2 probe thành công LB tự thêm lại vào pool.
3. **Tấn công & Chặn thật bằng `nftables` trên Linux**: chạy port scan / flood có kiểm soát từ Laptop B (hoặc `SentinelX-Node02`) vào `<TS_VM_01>` (đảm bảo IP máy bắn test **không** nằm trong `protected_cidrs` hay Whitelist; địa chỉ `100.x.y.z` của Tailscale được `LocalSafetyValidator` cho phép chặn hợp lệ trong khi Controller `<TS_LAPTOP_A>` vẫn luôn được bảo vệ) → Agent phát hiện, nhận lệnh `BLOCK_IP_NFTABLES`, kiểm chứng rule thật trên VM bằng `sudo nft list table inet sentinelx`, và verify gỡ chặn tự động/thủ công trên Dashboard.
4. **Kiểm thử qua 5G Hotspot iPhone**: chuyển cả Laptop A và Laptop B sang Wi-Fi phát từ iPhone → xác nhận toàn bộ kết nối Tailscale, telemetry và LB vẫn chạy thông suốt.

## 4. Quy trình bổ sung cho readiness `0012`

### Chuẩn bị DB và cấu hình

1. Sao lưu PostgreSQL trước khi nâng cấp. Trong PowerShell, dùng `pg_dump -Fc -f`
   bên trong container rồi `docker cp` file ra máy để tránh chuyển binary qua text
   pipeline. Ví dụ với user/database mặc định (đổi theo `.env` thực tế):

   ```powershell
   docker compose exec -T postgres_db pg_dump -U sentinelx -d sentinelx -Fc -f /tmp/sentinelx-before-0012.dump
   docker cp sentinelx_postgres:/tmp/sentinelx-before-0012.dump ./sentinelx-before-0012.dump
   ```

   Giữ backup ngoài Git. Thử restore vào database dùng một lần trước khi dùng nó làm
   phương án rollback. Không chạy `down -v` lên volume dữ liệu cần giữ.
2. Kiểm tra LB đang bật ở project nào. `0012` dừng nếu project dùng chung endpoint;
   tắt project không dùng trước khi nâng cấp. Đặt `SENTINELX_DEFAULT_LB_URL` đúng
   cho migration nếu các project dùng default thay vì URL riêng.
3. Đặt một `SENTINELX_LB_ADMIN_TOKEN` ngẫu nhiên trong `.env` local của Controller
   và cùng giá trị trong terminal chạy LB. Không commit secret. Trong container A,
   endpoint LB native là `http://host.docker.internal:8080`; từ VM/B/browser là
   `http://<TS_LAPTOP_A>:8080`. Hai địa chỉ phục vụ hai ngữ cảnh mạng khác nhau.
4. Rebuild/restart core rồi kiểm tra:

   ```powershell
   docker compose --profile core up -d --build
   docker compose exec -T sentinelx_controller uv run alembic current
   docker compose exec -T sentinelx_controller uv run alembic check
   ```

   Kết quả cần có head `0012_level2_readiness`, không có schema drift. Rebuild Agent
   bundle và cài release mới trên VM để heartbeat có runtime readiness.
   Upgrade xóa metric bản sao, giữ dòng id lớn nhất; downgrade không phục hồi bản sao.

### Backend systemd trên mỗi VM

Chép `lab/backend/app.py` tới `/opt/demo-webapp/app.py`, tạo venv tại
`/opt/demo-webapp/.venv`, cài `aiohttp` vào venv đó. Thư mục `/opt/demo-webapp` và
venv phải đọc/thực thi được bởi DynamicUser, không đặt symlink về home riêng.
Chép unit đi kèm vào `/etc/systemd/system/sentinelx-demo-workload.service` và tạo
`/etc/sentinelx-demo-workload.env` chứa `NODE_NAME=vm-node-01` (VM02 đổi tương ứng).
Tạo venv bằng Python hệ thống để `ProtectHome=yes` không chặn Python nằm trong home:

```bash
sudo python3 -m venv /opt/demo-webapp/.venv
sudo /opt/demo-webapp/.venv/bin/python -m pip install aiohttp
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now sentinelx-demo-workload
systemctl is-active sentinelx-demo-workload
curl -fsS http://127.0.0.1:8080/health
curl -fsS http://127.0.0.1:8080/stress/status
```

Unit dùng DynamicUser, không có capability, KillMode control-group, MemoryMax 768M.
CPU job dùng process độc lập cho từng vCPU, tối đa 32 worker và 60 giây; một job CPU
và một job RAM đồng thời là giới hạn. RAM tối đa cấu hình 256 MB mặc định, còn bị
giới hạn theo MemAvailable/cgroup; tự thu hồi sau duration. Không bảo đảm một job
RAM nhỏ sẽ vượt 85% tổng VM: đọc baseline thật và dùng ngưỡng lab phù hợp nếu cần,
ghi lại mọi thay đổi và khôi phục sau demo. Không tăng allocation tới OOM để đạt demo.

```bash
curl -fsS -X POST 'http://127.0.0.1:8080/stress/cpu?duration=25&workers=2'
curl -fsS -X POST 'http://127.0.0.1:8080/stress/memory?duration=20&mb=64'
curl -fsS -X POST http://127.0.0.1:8080/stress/reset
```

Stress API chỉ dùng trên mạng lab, không phải endpoint ứng dụng production. Test LB
ejection bằng `sudo systemctl stop sentinelx-demo-workload` trên VM02; không dừng
Agent/SSH/Tailscale. Khởi động lại bằng `sudo systemctl start sentinelx-demo-workload`.

### Preflight từ đúng vị trí mạng

Chạy từ repo trên A và B; nếu có repo/uv trong VM thì chạy thêm trong cả hai VM:

```bash
uv run python scripts/level2_preflight.py \
  --controller http://<TS_LAPTOP_A>:8000 \
  --lb http://<TS_LAPTOP_A>:8080 \
  --backend http://<TS_VM_01>:8080 --backend http://<TS_VM_02>:8080 \
  --project <PROJECT_UUID> --expect-nodes 2 --require-capture --require-firewall
```

PowerShell nhập cùng lệnh trên một dòng. Script chỉ đọc, xuất JSON và exit 1 nếu
TCP/HTTP, node count, heartbeat age, readiness hoặc owner/routable pool không đạt.
Lưu JSON theo tên máy. Với VM không có repo, dùng `curl -fsS` health/ready/backend
và `tailscale status`; không dùng kết quả trên host thay cho kiểm tra trong VM.
Kiểm tra thêm `/api/v1/system/ready` trả DB connected và metadata bundle available.

### Bằng chứng bắt buộc ngoài happy path

| Ca | Thao tác | Tiêu chí đạt |
|---|---|---|
| Mất Controller | Dừng Controller ngắn hạn rồi bật lại | Agent retry; FE mất kết nối; history/project được REST đồng bộ khi WS trở lại |
| Mất LB | Dừng LB trong lúc mở trang LB | Hiện dữ liệu cũ/lỗi, thời gian đọc cuối; không tiếp tục báo trạng thái xanh |
| Restart LB | Drain VM02, đóng browser, restart LB | Trong khoảng một chu kỳ supervisor + timeout, pool/health config trở lại, VM02 vẫn drain |
| Health failure | Stop backend VM02, giữ Agent | Sau ngưỡng probe, routing chỉ qua VM01; start lại phục hồi sau ngưỡng success |
| Metric retry | Agent gửi lại batch đã được DB ghi | REST không nhân đôi sample/process metadata |
| Thiếu capture | Thử với capture tắt hoặc thiếu quyền trong cấu hình test riêng | Resource vẫn chạy; readiness không ghi capture ready |
| Block/TTL | Gửi lưu lượng lab trực tiếp từ Ubuntu B tới VM01 | Rule owner UUID xuất hiện, chỉ peer test bị chặn, hết TTL/gỡ thủ công khôi phục |

Khi demo block, **đích là VM01 trực tiếp**. Nếu gửi qua HTTP LB, VM/backend thường
nhìn thấy source IP của LB, không phải peer tạo tải. Không thêm cả `100.64.0.0/10`
vào protected/whitelist. Chỉ bảo vệ chính xác IP Controller, LB, SSH admin dưới dạng
`/32` (IPv6 `/128`) ở cả Controller whitelist và cấu hình Agent; giữ peer test ngoài
các địa chỉ này. Xem `client_ip` backend/capture để xác nhận source thực tế. Nếu
tailnet ACL hoặc Tailscale netfilter chặn trước, phân biệt rõ với rule SentinelX.

Trước ca lỗi, mở sẵn console VMware. Sau mỗi ca: reset stress, bật backend/Agent,
khôi phục policy/ngưỡng/ACL thay đổi, un-drain theo ý định, xác nhận health và
`sudo nft list table inet sentinelx`. Không flush toàn bộ firewall của máy.
Lưu: sơ đồ/IP, output preflight, NTP, log Agent/service, detection ID → incident ID
→ action/ACK/TTL, pool state trước/sau và commit SHA. Loại token/identity khỏi ảnh/log.
Chỉ đánh dấu nghiệm thu Level 2 khi đã chạy trên hai máy thật; Docker QA là bằng chứng
riêng cho logic/kernel lab, không chứng minh VMware/Tailscale/systemd trên máy của nhóm.
