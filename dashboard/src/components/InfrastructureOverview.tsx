import { useEffect, useState, type ReactNode } from "react";
import { Activity, ChevronRight, TriangleAlert, ArrowUpRight, ArrowUp, ArrowDown, ArrowUpDown, Plus } from "lucide-react";
import type { DefenseAction, Incident, Node, Project, ProjectLBStatus, RealtimeMessage } from "../types";
import {
  nodeLabel,
  CPU_WARNING, RAM_WARNING, formatCpuUsage, formatMemoryUsage, formatDiskUsage, formatPercent,
  getNodeHardware, severityLabel,
} from "../presentation";
import { activeBlocks, DISK_WARNING, formatRate, resourceRows, resourceStatuses, nextHostSort, sortResourceRows } from "../overview";
import type { Histories, HostSort, HostSortKey, ResourceStatus } from "../overview";
import { pollLB } from "../pollLB";
import { KPICards } from "./KPICards";
import { formatRealtimeMessage, isNotableEvent } from "../events";

interface Props {
  filters?: ReactNode;
  lbRevision?: number;
  onAddNode: () => void;
  unavailable?: { incidents: boolean; actions: boolean };
  events?: RealtimeMessage[];
  activityState?: "loading" | "error" | "ready";
  onEvents: () => void;
  onInspectIncident: (incident: Incident) => void;
  isConnected: boolean;
  nodes: Node[];
  filtered?: Node[];
  statuses?: Map<string, ResourceStatus>;
  histories?: Histories;
  incidents?: Incident[];
  blockedIps?: number;
  actions?: DefenseAction[];
  now: number;
  project?: Project | null;
  isLoading?: boolean;
  onOpenDetail: (node: Node) => void;
  onViewHosts: () => void;
  onIncidents: () => void;
  onDefense: () => void;
  onOpenLoadBalancer: () => void;
}

function useLoadBalancer(revision: number, projectId?: string) {
  const [status, setStatus] = useState<ProjectLBStatus | null>();
  useEffect(() => {
    if (!projectId) return;
    return pollLB(projectId, setStatus, () => setStatus(null));
  }, [projectId, revision]);
  return status;
}

const sampleClock = new Intl.DateTimeFormat("vi-VN", {
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

function SampleTime({ time }: { time: number }) {
  if (!Number.isFinite(time)) return <>—</>;
  const date = new Date(time);
  return <time dateTime={date.toISOString()} title={date.toLocaleString("vi-VN")}>
    {sampleClock.format(date)}
  </time>;
}

function Age({ time, now }: { time: number; now: number }) {
  if (!Number.isFinite(time)) return <>—</>;
  const seconds = Math.floor((now - time) / 1000);
  const minutes = Math.floor(seconds / 60);
  const date = new Date(time);
  const label = seconds < -30 ? "Lệch giờ" : seconds < 5 ? "Vừa xong" : seconds < 60 ? seconds + " giây trước" :
    minutes < 60 ? minutes + " phút trước" :
    minutes < 1440 ? `${Math.floor(minutes / 60)} giờ ${String(minutes % 60).padStart(2, "0")} phút trước` :
    date.toLocaleDateString("vi-VN");
  return <time dateTime={date.toISOString()} title={date.toLocaleString("vi-VN")}>{label}</time>;
}

const priority = ["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"];

const hostColumns: { label: string; key?: HostSortKey }[] = [
  { label: "Tên máy", key: "name" }, { label: "Trạng thái" },
  { label: "CPU", key: "cpu" }, { label: "RAM", key: "memory" }, { label: "Ổ đĩa", key: "disk" },
  { label: "Nhận" }, { label: "Gửi" }, { label: "Mẫu cuối" },
];
const sortOptions = hostColumns.flatMap(({ label, key }) => key ? [
  { value: key + "-asc", label: label + (key === "name" ? " · A–Z" : " · Thấp trước"), sort: { key, ascending: true } },
  { value: key + "-desc", label: label + (key === "name" ? " · Z–A" : " · Cao trước"), sort: { key, ascending: false } },
] : []);

const usageFormats = { CPU: formatCpuUsage, RAM: formatMemoryUsage, "Ổ đĩa": formatDiskUsage };

function UsageCell({ label, percent, total, warning }: {
  label: keyof typeof usageFormats;
  percent: number | null;
  total?: number;
  warning?: boolean;
}) {
  const available = percent !== null && total !== undefined && Number.isFinite(total) && total > 0;
  const title = percent === null ? "Chưa có mẫu " + label :
    !available ? "Chưa có thông tin tổng " + label :
    label === "CPU" ? "Số vCPU sử dụng tương đương / tổng vCPU" : "Dung lượng sử dụng ước tính / tổng dung lượng";
  return <td data-label={label} title={title} className={warning ? "sx-usage hot" : "sx-usage"}>
    {available ? <>
      {usageFormats[label](percent, total)}
      <small>({formatPercent(percent)})</small>
    </> : "—"}
  </td>;
}

export function InfrastructureOverview({
  filters, lbRevision = 0, onAddNode, unavailable, nodes, filtered = nodes, histories = {}, project, incidents = [], actions = [], blockedIps = 0,
  events = [], activityState = "ready", now, isLoading = false, isConnected, onEvents, onInspectIncident,
  statuses = resourceStatuses(filtered, histories, now, incidents, actions),
  onOpenDetail, onViewHosts, onDefense, onIncidents, onOpenLoadBalancer,
}: Props) {
  const lbStatus = useLoadBalancer(lbRevision, project?.load_balancer?.enabled ? project.id : undefined);
  const [sort, setSort] = useState<HostSort>(null);
  const rows = sortResourceRows(resourceRows(filtered, histories, now), sort);
  const startOfToday = new Date(now).setHours(0, 0, 0, 0);
  const hostnames = new Map(nodes.map(n => [n.id, nodeLabel(n)]));
  const recentBlocks = activeBlocks(actions, now)
    .filter(a => hostnames.has(a.node_id))
    .sort((a, b) => Date.parse(b.applied_at ?? b.created_at) - Date.parse(a.applied_at ?? a.created_at))
    .slice(0, 3);
  const latest = incidents.filter(i => i.status === "DETECTED" || i.status === "MITIGATING")
    .sort((a, b) => priority.indexOf(a.severity) - priority.indexOf(b.severity) ||
      Date.parse(b.started_at) - Date.parse(a.started_at)).slice(0, 5);
  const activity = events.filter(isNotableEvent).slice(0, 5);

  return <div className="infrastructure-overview" role="region" aria-label="Tổng quan toàn cụm">
    <KPICards nodes={nodes} incidents={incidents} blockedIps={blockedIps} activeProject={project}
      isLoading={isLoading} unavailable={unavailable} status={lbStatus} onViewHosts={onViewHosts}
      onIncidents={onIncidents} onDefense={onDefense} onOpenLoadBalancer={onOpenLoadBalancer}/>
    <section className="sx-panel sx-machines" id="overview-machines" tabIndex={-1} aria-label="Tài nguyên từng máy chủ">
      <div className="sx-heading">
        <h2>Máy chủ <small>{rows.length === nodes.length ? nodes.length : rows.length + " / " + nodes.length}</small></h2>
        {filters}
        {nodes.length > 1 && <select className="sx-mobile-sort" aria-label="Sắp xếp máy chủ"
          value={sort ? sort.key + (sort.ascending ? "-asc" : "-desc") : ""}
          onChange={event => setSort(sortOptions.find(option => option.value === event.target.value)?.sort ?? null)}>
          <option value="">Sắp xếp mặc định</option>
          {sortOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>}
        <button type="button" className="btn btn-primary" onClick={onAddNode}>
          <Plus size={16} aria-hidden="true"/> Thêm máy chủ
        </button>
      </div>
      {rows.length === 0 ? <div className="sx-empty">{isLoading ? "Đang tải dữ liệu…" :
        nodes.length ? "Không tìm thấy máy chủ. Thử đổi từ khóa hoặc bỏ bộ lọc." : "Dự án chưa có máy chủ."}</div> :
        <table className="sx-hosts">
          <thead><tr>
            {hostColumns.map(({ key, label }) => {
              if (!key) return <th scope="col" key={label}>{label}</th>;
              const active = sort?.key === key;
              const Icon = !active ? ArrowUpDown : sort.ascending ? ArrowUp : ArrowDown;
              const next = nextHostSort(sort, key);
              const title = "Sắp xếp theo " + label + (key === "name" ? "" : " (%)") +
                (next.ascending ? " tăng dần" : " giảm dần");
              return <th scope="col" key={key} aria-sort={active ? (sort.ascending ? "ascending" : "descending") : undefined}>
                <button type="button" className="sx-host-sort" onClick={() => setSort(next)} title={title} aria-label={title}>
                  {label}<Icon size={13} aria-hidden="true"/>
                </button>
              </th>;
            })}
            <th scope="col"><span className="sr-only">Chi tiết</span></th>
          </tr></thead>
          <tbody>{rows.map(({node, cpu, memory, disk, rx, tx, time, stale}) => {
            const hw = getNodeHardware(node);
            const { health, label, detail } = statuses.get(node.id)!;
            const hot = cpu !== null && cpu >= CPU_WARNING;
            const full = memory !== null && memory >= RAM_WARNING;
            return <tr key={node.id} onClick={() => onOpenDetail(node)}>
              <th scope="row"><button type="button" aria-label={"Chi tiết " + nodeLabel(node)}>
                {nodeLabel(node)}<small>{node.ip_address}</small></button></th>
              <td><span className={"sx-state " + health} title={detail}>{health === "warn" ? <TriangleAlert size={14}/> : <i/>}{label}</span></td>
              {stale || node.status !== "online" ? <td colSpan={5} className="sx-no-data">
                {stale ? "Chưa nhận mẫu mới" : node.status === "unenrolled" ? "Đang chờ Agent" : null}
              </td> : <>
                <UsageCell label="CPU" percent={cpu} total={hw.cpuCores} warning={hot}/>
                <UsageCell label="RAM" percent={memory} total={hw.totalMemoryBytes} warning={full}/>
                <UsageCell label="Ổ đĩa" percent={disk} total={hw.totalDiskBytes} warning={disk !== null && disk >= DISK_WARNING}/>
                <td data-label="Nhận">{formatRate(rx)}</td>
                <td data-label="Gửi">{formatRate(tx)}</td>
              </>}
              <td data-label="Mẫu cuối">
                {node.status === "offline" && time < startOfToday ? null : <SampleTime time={time}/>}
              </td>
              <td className="sx-chevron"><ChevronRight size={15} aria-hidden="true"/></td>
            </tr>;
          })}</tbody>
        </table>}
    </section>

    <div className="sx-feed">
      <section className="sx-panel" aria-labelledby="overview-incidents">
        <div className="sx-heading"><h2 id="overview-incidents">Sự cố cần xử lý</h2>
          <button className="sx-link" onClick={onIncidents}>Tất cả sự cố <ArrowUpRight size={15}/></button>
        </div>
        {unavailable?.incidents ? <p className="sx-paused">Chưa tải được danh sách sự cố.</p> :
          !latest.length ? <p className="sx-empty">{isLoading ? "Đang tải sự cố…" : "Không có sự cố đang mở."}</p> :
          latest.map(i => <button key={i.id} className="sx-record" onClick={() => onInspectIncident(i)}>
          <span>
            <strong>{i.title}</strong>
            <small>{i.node_id ? hostnames.get(i.node_id) ?? "Chưa rõ máy chủ" : "Toàn dự án"}
              {i.attacker_ip && " · IP nguồn " + i.attacker_ip}
              {i.status === "MITIGATING" && " · Đang xử lý"}
            </small>
          </span>
          <span className="sx-end">
            <b className={i.severity}>{severityLabel(i.severity)}</b>
            <Age time={Date.parse(i.started_at)} now={now}/>
          </span>
        </button>)}
      </section>
      <section className="sx-panel" aria-labelledby="overview-activity">
        <div className="sx-heading"><h2 id="overview-activity">Hoạt động gần đây</h2>
          <button className="sx-link" onClick={onEvents}>Nhật ký <ArrowUpRight size={15}/></button>
        </div>
        {!isConnected && <p className="sx-paused">Đang chờ kết nối lại với Controller.</p>}
        {activityState === "error" && <p className="sx-paused">Không tải được lịch sử hoạt động. Hãy làm mới để thử lại.</p>}
        {!activity.length && activityState === "loading" && <p className="sx-empty" role="status">Đang tải hoạt động…</p>}
        {!activity.length && activityState === "ready" && isConnected && <p className="sx-empty">
          <Activity size={21} aria-hidden="true" />
          Dự án chưa có hoạt động nào được ghi nhận.
        </p>}
        {activity.map(e => <div key={[e.event, e.timestamp, e.data.node_id, e.data.id].join("/")} className="sx-record">
          <span>
            <strong>{e.event === "incident_alert" && e.data.title
              ? "Phát hiện sự cố · " + String(e.data.title)
              : formatRealtimeMessage(e)}</strong>
            <small>{hostnames.get(e.data.node_id ?? "") ?? String(e.data.hostname ?? project?.name ?? "Controller")}</small>
          </span>
          <Age time={Date.parse(e.timestamp)} now={now}/>
        </div>)}
      </section>
      {!unavailable?.actions && recentBlocks.length > 0 && <section className="sx-panel" aria-labelledby="overview-blocks">
        <div className="sx-heading"><h2 id="overview-blocks">Lệnh chặn còn hiệu lực</h2>
          <button className="sx-link" onClick={onDefense}>Tường lửa <ArrowUpRight size={15}/></button>
        </div>
        {recentBlocks.map(a => <div key={a.id} className="sx-record">
          <span><strong>{a.target_ip}</strong><small>{hostnames.get(a.node_id)}</small></span>
          <Age time={Date.parse(a.applied_at ?? a.created_at)} now={now}/>
        </div>)}
      </section>}
    </div>
  </div>;
}
