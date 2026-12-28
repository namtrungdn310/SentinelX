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

### Bước 5 — Thêm máy Linux từ dashboard

1. Đặt `SENTINELX_AGENT_CONTROLLER_URL=http://<TS_LAPTOP_A>:8000` cho dịch vụ Controller trước khi khởi động. Kiểm tra `controller_url` trong `GET /api/v1/system/agent-bundle`.
2. Mở dự án trên dashboard → **Tổng quan → Máy chủ → Thêm máy chủ**. Nhập tên hiển thị nếu cần. Chọn **Tạo lệnh cài đặt** riêng cho từng VM mới.
3. Kiểm tra các [gói cần thiết](AGENT_INSTALLATION.md). Trong **Tùy chọn giám sát và bảo vệ**, chọn giao diện mạng phù hợp, ví dụ `tailscale0` khi giám sát lưu lượng Tailscale. Kiểm tra IP quản trị thuộc danh sách an toàn trước khi bật phòng thủ.
4. Sao chép lệnh và chạy trên đúng máy Linux. Lệnh tự kiểm tra gói, cài Agent, đăng ký và bật dịch vụ systemd. Không gửi lệnh cho người khác hoặc dùng lại trên VM thứ hai.
5. Kiểm tra `systemctl status sentinelx-agent`, danh sách `protected_cidrs` trong `/etc/sentinelx-agent/agent.yaml` và trạng thái trên dashboard. Máy đã có Agent giữ nguyên cấu hình khi nâng cấp theo hướng dẫn `manage.py update`.

- **Tiêu chí PASS Bước 5**: Cả hai node ONLINE, đúng hardware riêng, có metric mới;
  resource/capture/firewall báo ready nếu đã bật. Capture disabled/degraded không
  được coi là đã nghiệm thu M2 chỉ vì heartbeat vẫn chạy. Đồng bộ giờ qua NTP:
  `timedatectl status` trong cả hai VM và Ubuntu host, `w32tm /query /status` trên A.

### Bước 6 — Kích hoạt Load Balancer Pool & Chính sách Bảo vệ từ Dashboard
- **Thao tác**:
  1. Vào mục **Cân bằng tải** của Project → bật Load Balancer (đặt Endpoint `http://host.docker.internal:8080` hoặc giữ mặc định nếu đã set `SENTINELX_DEFAULT_LB_URL`), chọn thuật toán `Round Robin`, health path `/health`.
  2. Chọn từng máy trong danh sách đang kết nối, chọn IP Tailscale của máy và nhập cổng HTTP của dịch vụ (ví dụ `8080`) rồi đưa vào Pool.
  3. Vào mục **Chính sách bảo vệ**:
     - Thêm `<TS_LAPTOP_A>/32` vào **Danh sách an toàn (Whitelist)**.
     - Bật các chính sách cần demo (ví dụ phát hiện quá tải CPU/RAM, SYN Flood / Port Scan).
     - CPU/RAM/disk mặc định dùng `ALERT_ONLY`. Policy legacy đặc quyền bị tắt khi nâng cấp
       `0012`: chỉnh về alert-only và bật lại trước demo. Không nâng Agent lên root.
     - Một LB endpoint chỉ bật ở **một project**. Project khác dùng LB instance khác.
       Tắt LB phải sync dọn pool thành công mới nhường endpoint; không bật nhiều
       project lần lượt để thay pool của cùng một proxy.
- **Tiêu chí PASS Bước 6**: Gọi nhiều lần `curl http://<TS_LAPTOP_A>:8080/` từ Laptop B hoặc Laptop A thấy response luân phiên `vm-node-01` ↔ `vm-node-02`; trang **Cân bằng tải** hiển thị 2 backend khỏe mạnh và tăng số request thực tế.

### Bước 7 — Chạy Bộ Kịch bản Nghiệm thu Mức 2 & Thu thập Bằng chứng Báo cáo
Thực hiện lần lượt 4 kịch bản và chụp ảnh/lưu log đưa vào báo cáo:
1. **CPU và RAM trên VM thật qua LB**. Laptop B gửi từng request đến Laptop A theo [quy trình bên dưới](#demo-qua-lb). HTTP 202 xác nhận job đã khởi động. Dùng telemetry và sự cố của đúng node để xác minh kết quả.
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

   Kết quả cần có head `0016_firewall_history`, không có schema drift. Rebuild Agent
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

<a id="demo-qua-lb"></a>

### Demo cân bằng tải, CPU và RAM từ Windows

Để tạo bộ tệp bấm đúp cho Laptop B, trên Laptop A chạy một lần ở gốc repo
`powershell.exe -NoProfile -File .\scripts\level2_client.ps1 -LoadBalancer <TS_LAPTOP_A>`.
Script lưu ba tệp trong `deploy/multihost/SentinelX-Client/` của dự án.
Gửi `deploy/multihost/SentinelX-Client.zip` cho Thịnh giải nén.
Trong thư mục đã giải nén, mở CMD hoặc PowerShell và chọn **một** lệnh mỗi lượt.

| Mục đích | Lệnh dùng chung cho CMD và PowerShell |
| --- | --- |
| Kiểm tra phân phối tải | `.\00-LB.cmd` |
| Xuất báo cáo đơn hàng (CPU) | `.\01-CPU-Xuat-bao-cao.cmd` |
| Nạp danh mục (RAM) | `.\02-RAM-Nap-danh-muc.cmd` |

Các tệp chạy ngay khi mở và chỉ dừng ở cuối để bạn đọc kết quả.
Script tạo mới `00-LB.cmd` với 3 yêu cầu GET tuần tự và ghi đè tệp cũ khi chạy lại.

Trên trang **Cân bằng tải**, đối chiếu cột `node_name` trong terminal với số yêu cầu
tăng thêm của từng máy. Khi có ít nhất hai máy sẵn sàng, có thể **Tạm rút** một máy,
chạy lại lệnh và kiểm tra máy đó không nhận yêu cầu mới. Chọn **Bật lại** và kiểm tra
phân phối lần nữa. Với **Least In-Flight**, khi mọi máy cùng có 0 yêu cầu đang xử lý,
LB chọn luân phiên. Cần các yêu cầu đang xử lý đồng thời để thấy sự khác biệt.

Để demo từng lượt đọc danh mục, thay `<TS_LAPTOP_A>` bằng IP Tailscale của LB
và chạy lệnh sau trong CMD hoặc PowerShell. Mỗi lượt gửi đúng một yêu cầu.

```bat
curl.exe -sS --max-time 5 -D - -o NUL http://<TS_LAPTOP_A>:8080/catalog/products | findstr.exe /I "HTTP/ X-Node X-Cache"
```

`X-Node` cho biết máy xử lý. `X-Cache` cho biết dữ liệu có sẵn trong bộ nhớ
đệm của máy đó hay không. Khi máy trả về `MISS`, ứng dụng vẫn tạo và trả danh mục.

**Laptop B (Thịnh)** mở PowerShell, thay `<TS_LAPTOP_A>` bằng IPv4 Tailscale
của máy Trung. Chỉ dùng một địa chỉ LB cho cả ba VM. Mỗi request được
chuyển tới **một** backend đang khỏe. Với Round Robin và pool ổn định,
ba GET liên tiếp không xen request khác sẽ đi qua đủ ba node, thứ tự bắt đầu tùy lúc.

```powershell
$lb = 'http://<TS_LAPTOP_A>:8080'
1..3 | ForEach-Object { Invoke-RestMethod "$lb/" } |
    Format-Table node_name, client_ip, peer_ip
```

`client_ip` là IP Tailscale của Thịnh. `peer_ip` là IP kết nối TCP của LB.
Agent và nftables trên VM vẫn thấy IP của LB ở tầng mạng.

**Xuất báo cáo đơn hàng**. Thịnh gửi một yêu cầu trên PowerShell.

```powershell
Invoke-RestMethod -Method Post -Uri "$lb/reports/orders/export"
```

Hai tiến trình xử lý các lô đơn hàng mẫu, xuất CSV và nén gzip tối đa 30 giây.
Mỗi tiến trình chỉ giữ lô nén gần nhất. Tệp mẫu ở
`/reports/orders/latest.csv.gz` trên đúng backend đã xử lý. Theo dõi máy
có tên trong trường `node` ở **Máy chủ** và **Sự cố an ninh**. CPU toàn VM
cần đạt 80% (nghiêm trọng từ 95%) trong ba mẫu liên tiếp. Chờ bài CPU kết thúc.

**Nạp trước danh mục sản phẩm**. Thịnh gửi một yêu cầu riêng.

```powershell
Invoke-RestMethod -Method Post -Uri "$lb/catalog/preload"
```

Dịch vụ tạo các trang JSON từ dữ liệu mẫu, giữ tối đa 160 MiB dữ liệu trong
cache tối đa 30 giây tính từ lúc bắt đầu. Trên cùng backend, `GET /catalog/products`
trả trang đầu với header `X-Cache: HIT` khi có cache và `MISS` sau khi thu hồi.
Mỗi lượt qua LB có thể chọn máy khác. Dùng trường `node` trong phản hồi POST
để đối chiếu đúng máy trên dashboard.

**Cài một lần khi dựng mới**. Dùng unit ở `deploy/lab/sentinelx-demo-workload.service`.
Trên cả ba VM đặt `MemoryHigh=208M` và giữ `MemoryMax=768M` cho workload.
Tạo file bổ sung `/etc/systemd/system/sentinelx-agent.service.d/resource.conf`
với nội dung sau trên các VM dùng cgroup v2.

```ini
[Service]
Environment=SENTINELX_MONITORED_MEMORY_UNIT=sentinelx-demo-workload.service
```

Cập nhật Controller trước Agent, chạy `sudo systemctl daemon-reload` rồi
`sudo systemctl restart sentinelx-demo-workload sentinelx-agent`. Kiểm tra cả hai
unit đã được enable. Mỗi lần sau, đăng nhập hai máy Windows, bật mạng và chờ
LB hiển thị 3/3 khỏe. Dùng lại hai lệnh POST. Không cần chạy script đổi ngưỡng
hoặc khởi động lại Controller.

**Cách đọc cảnh báo**. Agent đo `memory.current / memory.high` của cả dịch vụ
(kể cả tiến trình và chi phí bộ nhớ đệm). Khi ba mẫu liên tiếp đạt 85%,
xem **RAM dịch vụ gần giới hạn**. Từ 95% là mức nghiêm trọng. RAM tổng VM
vẫn đo riêng với ngưỡng 85% và 95%. Mặc định dự án mới chỉ cảnh báo.

#### Tự phục hồi CPU và RAM cho SentinelX Demo

Khi dựng lại, cài Controller, Agent và `lab/backend/app.py` cùng phiên bản. Sau khi cấu hình RAM như trên, từ thư mục gốc dự án trên từng VM Linux chạy một lần

```bash
sudo install -D -m 0644 deploy/multihost/70-recovery.conf /etc/systemd/system/sentinelx-demo-workload.service.d/70-recovery.conf
sudo install -D -m 0644 deploy/multihost/70-workload-recovery.conf /etc/systemd/system/sentinelx-agent.service.d/70-workload-recovery.conf
sudo systemctl daemon-reload
sudo systemctl restart sentinelx-demo-workload sentinelx-agent
sudo systemctl is-active sentinelx-demo-workload sentinelx-agent
```

Trong **Chính sách bảo vệ → Tài nguyên**, dùng công tắc **Tự động** ở từng dòng. Bật CPU để khởi động lại dịch vụ demo khi đủ điều kiện. Bật RAM để dọn bộ nhớ đệm danh mục. Tắt công tắc để chỉ ghi nhận cảnh báo cho các sự cố tiếp theo. Ổ đĩa luôn chỉ cảnh báo. Nút sửa dùng để chỉnh thời gian nghỉ và thời hạn chặn IP cho các chính sách mạng. Thiết lập được lưu theo dự án.

1. Chạy `01-CPU-Xuat-bao-cao.cmd` một lần. Ghi lại tên máy do LB chọn. Khi đủ ba mẫu CPU cao và đúng tác vụ xuất báo cáo, dịch vụ khởi động lại trên máy đó. Báo cáo dở dang bị hủy. Agent kiểm tra PID mới và HTTP health.
2. Sau khi dịch vụ khỏe, chạy `02-RAM-Nap-danh-muc.cmd` một lần. Khi RAM dịch vụ vượt ngưỡng đủ ba mẫu, ứng dụng giải phóng danh mục và vẫn giữ PID.
3. Đối chiếu **Sự cố an ninh → Chi tiết** và **Nhật ký sự kiện**. Chỉ tính là tự phục hồi khi Agent xác nhận đã thực thi. Tác vụ tự dừng sau 30 giây cũng làm tài nguyên giảm. Cả hai thao tác đều không chặn IP.
4. Nếu thử lại trên cùng máy, chờ hết thời gian nghỉ của từng chính sách kể từ lần cấp lệnh trước (CPU 5 phút, RAM 3 phút với cấu hình demo). Bộ phát hiện cũng có khoảng nghỉ 60 giây. Sự cố tự đóng sau khoảng 120 giây có mẫu bình thường.


Muốn dừng sớm, trên console của đúng VM chạy
`curl -fsS -X POST http://127.0.0.1:8080/stress/reset`.

#### Ghi rõ vai trò của IP trong danh sách an toàn

Khi build dashboard, có thể truyền `VITE_PROTECTED_ADDRESS_LABELS` qua `build.args` của dịch vụ `sentinelx_dashboard`. Giá trị là chuỗi JSON ánh xạ CIDR trong `SENTINELX_SAFETY__PROTECTED_CIDRS` sang tên hiển thị công khai, ví dụ `'{"192.0.2.10/32":"Máy quản trị · Kết nối qua Tailscale"}'`. Xác minh IP của từng card bằng `Get-NetIPAddress -AddressFamily IPv4` trên Windows. Khi đổi IP, cập nhật nhãn và build lại dashboard. Nhãn chỉ mô tả các mục Controller đã bảo vệ.

#### Dựng lại đường vào LB qua Tailscale

- Laptop A giữ cổng HTTP của LB trên loopback. Gắn
  `deploy/multihost/lb-ingress.conf.template` vào
  `/etc/nginx/templates/lb-ingress.conf.template:ro` của Nginx dashboard.
  Publish thêm `127.0.0.1:18080:18080`. Đặt `SENTINELX_LB_UPSTREAM=sentinelx_lb:8080`.
- Cấp cùng một `SENTINELX_LB_INGRESS_TOKEN` ngẫu nhiên (64 ký tự hex) cho
  Nginx và LB qua môi trường riêng. Không lưu token trong Git. Nginx ghi đè
  IP do client tự khai. LB xác thực ingress và loại token trước khi chuyển tiếp.
- Trên Laptop A dùng `tailscale serve --bg --tcp=8080 --proxy-protocol=2 tcp://127.0.0.1:18080`.
  Cổng này ẩn `/lb/*`. Chạy preflight quản trị tại Laptop A bằng `http://127.0.0.1:8080`.
- Đặt `SENTINELX_LAB_TRUSTED_LB_IP=<TS_LAPTOP_A>` trong service workload
  của từng VM và restart service. Chỉ tin IP chuyển tiếp khi peer khớp.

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
