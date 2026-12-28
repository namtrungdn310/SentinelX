import { BrickWall, Network, Server, ShieldAlert } from "lucide-react";
import type { Incident, Node, Project, ProjectLBStatus } from "../types";

export function KPICards({
  nodes, incidents = [], activeProject, isLoading, onOpenLoadBalancer,
  blockedIps = 0, status, onIncidents, onDefense, onViewHosts, unavailable,
}: {
  nodes: Node[];
  incidents?: Incident[];
  activeProject?: Project | null;
  isLoading: boolean;
  unavailable?: { incidents: boolean; actions: boolean };
  blockedIps?: number;
  status?: ProjectLBStatus | null;
  onOpenLoadBalancer?: () => void;
  onIncidents?: () => void;
  onDefense?: () => void;
  onViewHosts?: () => void;
}) {
  const online = nodes.filter(n => n.status === "online").length;
  const offline = nodes.filter(n => n.status === "offline").length;
  const waiting = nodes.length - online - offline;
  const open = incidents.filter(i => i.status === "DETECTED" || i.status === "MITIGATING");
  const threats = new Set(open.map(i => i.attacker_ip).filter(Boolean));
  const critical = open.filter(i => i.severity === "CRITICAL").length;
  const high = open.filter(i => i.severity === "HIGH").length;
  const lb = activeProject?.load_balancer;
  const ready = status?.reachable && status.enabled && status.project_id === activeProject?.id &&
    status.sync_status === "synced" && status.algorithm === lb?.algorithm;
  const issue = status !== undefined && (!ready || status.routable_backends < status.total_backends ||
    !status.total_backends);
  const connection = [offline && offline + " mất kết nối", waiting && waiting + " chờ đăng ký"]
    .filter(Boolean).join(" · ");
  const severity = [critical && critical + " khẩn cấp", high && high + " mức cao"]
    .filter(Boolean).join(" · ");
  const algorithm = (status?.algorithm ?? lb?.algorithm) === "least_in_flight" ? "Least In-Flight" : "Round Robin";
  const lbDetail = status === undefined ? "Đang kiểm tra…" : !status?.reachable ? "Không thể kết nối" :
    status.sync_status === "error" ? "Lỗi đồng bộ" : !ready ? "Chờ đồng bộ cấu hình" :
    !status.total_backends ? "Chưa có máy nhận tải" :
    status.routable_backends < status.total_backends
      ? (status.total_backends - status.routable_backends) + " máy không nhận tải" : "Nhận tải · " + algorithm;
  return (
    <section className="summary-line" aria-label="Chỉ số tổng quan" aria-busy={isLoading}>
      <button className={offline ? "stat-offline" : ""} onClick={onViewHosts}>
        <Server size={18} aria-hidden="true" />
        <span>Máy chủ trực tuyến</span>
        <strong className="stat-value">{isLoading ? "—" : <>{online}<span>/ {nodes.length}</span></>}</strong>
        <small>{isLoading ? "Đang tải…" : connection || (nodes.length ? "Tất cả đã kết nối" : "Chưa có máy chủ")}</small>
      </button>
      {lb?.enabled && (
        <button className={issue ? "stat-attention" : ""} onClick={onOpenLoadBalancer}
          title={status?.sync_message || "Số máy có thể nhận tải trên tổng số máy trong nhóm"}>
          <Network size={18} aria-hidden="true" />
          <span>Cân bằng tải</span>
          <strong className="stat-value">{ready ? status.routable_backends : "—"}{ready && <span>/ {status.total_backends}</span>}</strong>
          <small>{lbDetail}</small>
        </button>
      )}
      <button className={open.length ? "stat-attention" : ""} onClick={onIncidents}>
        <ShieldAlert size={18} aria-hidden="true" />
        <span>Sự cố đang mở</span><strong className="stat-value">{isLoading || unavailable?.incidents ? "—" : open.length}</strong>
        <small>{isLoading ? "Đang tải…" : unavailable?.incidents ? "Chưa đồng bộ" : [severity, threats.size && threats.size + " IP nghi vấn"].filter(Boolean).join(" · ") ||
          (open.length ? "Cần xem xét" : "Không có sự cố mở")}</small>
      </button>
      <button onClick={onDefense}>
        <BrickWall size={18} aria-hidden="true" />
        <span>IP đang chặn</span><strong className="stat-value">{isLoading || unavailable?.actions ? "—" : blockedIps}</strong>
        <small>{unavailable?.actions ? "Chưa đồng bộ" : "Xem tường lửa"}</small>
      </button>
    </section>
  );
}
