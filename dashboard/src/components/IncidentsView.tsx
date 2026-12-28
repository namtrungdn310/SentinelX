import { useClock } from "../useClock";
import { useEffect, useState } from "react";
import type { DefenseAction, Incident, Node } from "../types";
import { fetchDefenseActions, fetchIncidents } from "../api";
import { HistoryCleanup } from "./HistoryCleanup";
import { SEVERITY_LABELS } from "../presentation";
import { hostName, incidentStates, reaction, stamp } from "../protection";
import { IncidentDetailModal } from "./IncidentDetailModal";
import type { SecurityToastPayload } from "./SecurityToast";
import { HostFilter, Records, Totals } from "./Operations";

interface Props {
  selectedProjectId: string | null;
  nodes: Node[];
  initialIncident?: Incident | null;
  incidentRevision?: number;
  onIncidentsSynced?: (items: Incident[]) => void;
  onNotify?: (toast: SecurityToastPayload) => void;
  initialIncidents?: Incident[];
  initialDefenseActions?: DefenseAction[];
}

export function IncidentsView({ selectedProjectId, nodes = [], initialIncident, incidentRevision,
  onIncidentsSynced, onNotify, initialIncidents, initialDefenseActions }: Props) {
  const [items, setItems] = useState(initialIncidents);
  const [actions, setActions] = useState(initialDefenseActions ?? []);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [selected, select] = useState(initialIncident);
  const [kind, setKind] = useState("Tất cả");
  const [query, setQuery] = useState("");
  const [host, setHost] = useState("");
  const [status, setStatus] = useState("");
  const [severity, setSeverity] = useState("");
  const [hours, setHours] = useState(0);
  const now = useClock();
  useEffect(() => {
    if (!selectedProjectId) return;
    let cancelled = false;
    const params = { projectId: selectedProjectId, limit: 100, allPages: true };
    void Promise.all([fetchIncidents(params), fetchDefenseActions(params)]).then(([list, commands]) => {
      if (cancelled) return;
      setItems(list);
      setActions(commands);
      onIncidentsSynced?.(list);
      setError("");
    }).catch(() => { if (!cancelled) setError("Không đồng bộ được sự cố và lệnh bảo vệ."); });
    return () => { cancelled = true; };
  }, [selectedProjectId, incidentRevision, retry, onIncidentsSynced]);

  const all = items ?? [];
  const open = all.filter(i => ["DETECTED","MITIGATING"].includes(i.status));
  const rows = all.filter(i => {
    const n = nodes.find(n => n.id === i.node_id);
    return (kind === "Tất cả" || (kind === "Mạng") === Boolean(i.attacker_ip)) &&
      (!host || host === i.node_id) && (!status || status === i.status) &&
      (!severity || severity === i.severity) && (!hours || Date.parse(i.started_at) >= now - hours * 3600000) &&
      [i.id,i.title,i.attacker_ip,n?.hostname,n?.display_name,n?.ip_address].join(" ").toLowerCase().includes(query.trim().toLowerCase());
  });
  const filters = [kind,query,host,status,severity,hours];
  const reload = () => setRetry(v => v+1);
  return <>
    <div className="page-heading">
      <h1>Sự cố</h1>
      <HistoryCleanup kind="incidents" projectId={selectedProjectId} disabled={!!error}
        entries={rows.filter(i => i.status === "RESOLVED")} describe={i => ({
          title: i.title,
          detail: [hostName(nodes,i.node_id), i.attacker_ip, stamp(i.started_at)].filter(Boolean).join(" · "),
        })} onReload={reload} onNotify={onNotify}/>
    </div>
    <section className="ops">
    <Totals known={!!items && !error} values={[
      ["Đang mở", open.length],
      ["Khẩn cấp đang mở", open.filter(i => i.severity === "CRITICAL").length, "crit"],
      ["Đang xử lý", open.filter(i => i.status === "MITIGATING").length, "warn"],
      ["Đã giải quyết", all.filter(i => i.status === "RESOLVED").length, "ok"],
    ]}/>
    {error && <div role="alert">{error} <button className="text-button" onClick={reload}>Thử lại</button></div>}
    <div className="sx-panel">
      <div className="ops-tools">
        <div className="ops-tabs">{["Tất cả","Tài nguyên","Mạng"].map(k =>
          <button key={k} aria-pressed={kind===k} onClick={() => setKind(k)}>{k}</button>)}</div>
        <input id="ops-search" type="search" aria-label="Tìm sự cố" placeholder="Tìm sự cố, máy chủ, IP…" value={query} onChange={e=>setQuery(e.target.value)}/>
        <HostFilter nodes={nodes} value={host} change={setHost}/>
        <select aria-label="Mức độ" value={severity} onChange={e=>setSeverity(e.target.value)}>
          <option value="">Tất cả mức độ</option>{Object.entries(SEVERITY_LABELS).map(([v,s])=><option key={v} value={v}>{s}</option>)}
        </select>
        <select aria-label="Trạng thái" value={status} onChange={e=>setStatus(e.target.value)}>
          <option value="">Tất cả trạng thái</option>{Object.entries(incidentStates).map(([v,s])=><option key={v} value={v}>{s}</option>)}
        </select>
        <select aria-label="Thời gian phát hiện" value={hours} onChange={e=>setHours(Number(e.target.value))}>
          <option value="0">Mọi thời điểm</option><option value="1">1 giờ qua</option><option value="24">24 giờ qua</option><option value="168">7 ngày qua</option>
        </select>
        {filters.slice(1).some(Boolean) && <button className="text-button" onClick={() => {
          setHost(""); setSeverity(""); setStatus(""); setQuery(""); setHours(0);
        }}>Xóa bộ lọc</button>}
      </div>
      <Records key={JSON.stringify(filters)} rows={rows} label="Danh sách sự cố"
        headers={["Sự cố","Máy chủ","Mức độ","Trạng thái","Phản ứng hệ thống","Phát hiện"]}
        empty={error ? "Chưa có dữ liệu tin cậy" : !items ? "Đang tải…" : "Không có sự cố phù hợp"}
        render={i=><tr key={i.id}>
          <td><button className="ops-link" onClick={() => select(i)}>{i.title}</button>{i.attacker_ip && <small>IP nguồn {i.attacker_ip}</small>}</td>
          <td>{hostName(nodes,i.node_id)}</td>
          <td><span className={`ops-badge ${i.severity === "CRITICAL" ? "bad" : i.severity === "HIGH" ? "warn" : ""}`}>{SEVERITY_LABELS[i.severity]}</span></td>
          <td>{incidentStates[i.status]}</td>
          <td>{reaction(i,actions,now)}</td>
          <td>{stamp(i.started_at)}</td>
        </tr>}/>
    </div>
    {selected && <IncidentDetailModal key={selected.id} incident={all.find(i=>i.id===selected.id) ?? selected} isOpen nodes={nodes}
      revision={incidentRevision} onClose={()=>select(null)} onNotify={onNotify} defenseActions={actions}
      onIncidentUpdated={()=>{ select(null); reload(); }}/>}
    </section>
  </>;
}
