import { useClock } from "../useClock";
import { useEffect, useState, useRef } from "react";
import type { Node, DefenseAction, Incident } from "../types";
import { cancelDefenseAction, fetchDefenseActions, fetchIncidentDetail, revertDefenseAction } from "../api";
import { formatPolicyDuration } from "../presentation";
import { actionText, expiry, hostName, readyForFirewall, stamp } from "../protection";
import { activeBlocks } from "../overview";
import { HostFilter, Records, Totals } from "./Operations";
import { ManualBlockModal } from "./ManualBlockModal";
import { HistoryCleanup } from "./HistoryCleanup";
import type { SecurityToastPayload } from "./SecurityToast";

interface Props {
  selectedProjectId?: string | null;
  nodes: Node[];
  defenseRevision?: number;
  policyRevision?: number;
  onActionsSynced?: (actions: DefenseAction[]) => void;
  onIncident?: (incident: Incident) => void;
  onNotify?: (toast: SecurityToastPayload) => void;
  initialActions?: DefenseAction[];
  initialHistory?: boolean;
}

export function DefenseView({ selectedProjectId, nodes, defenseRevision, policyRevision,
  onActionsSynced, onIncident, onNotify, initialActions, initialHistory=false }: Props) {
  const [data,setData] = useState(initialActions);
  const [error,setError] = useState("");
  const [busy,setBusy] = useState("");
  const [history,setHistory] = useState(initialHistory);
  const [host,setHost] = useState("");
  const [query,setQuery] = useState("");
  const [status,setStatus] = useState("");
  const [modal,setModal] = useState(false);
  const [revision,reload] = useState(0);
  const now = useClock();
  const sync = useRef(onActionsSynced);
  useEffect(()=>{sync.current=onActionsSynced;},[onActionsSynced]);
  useEffect(()=>{
    if (!selectedProjectId) return;
    let cancelled = false;
    void fetchDefenseActions({ projectId:selectedProjectId, firewallHistory:true, allPages:true, limit:100 }).then(list=>{
      if (cancelled) return;
      setData(list); sync.current?.(list); setError("");
    }).catch(()=>{if (!cancelled) setError("Không đồng bộ được các lệnh tường lửa.");});
    return ()=>{cancelled=true;};
  },[selectedProjectId,defenseRevision,revision]);
  const commands = (data??[]).filter(a=>["BLOCK_IP_NFTABLES","UNBLOCK_IP_NFTABLES","RATE_LIMIT"].includes(a.action_type));
  const active = activeBlocks(commands,now);
  const pending = commands.filter(a=>["PENDING","SENT"].includes(a.status));
  const ready = nodes.filter(readyForFirewall);
  const rows = (history ? commands : active).filter(a=>
    (!host || a.node_id===host) && (!history || !status || actionText(a,now)===status) &&
    [a.target_ip,hostName(nodes,a.node_id)].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  async function change(a:DefenseAction, cancel:boolean) {
    const name = cancel ? "Hủy lệnh" : "Gỡ chặn";
    if (!window.confirm(`${name} với IP ${a.target_ip} trên ${hostName(nodes,a.node_id)}?`)) return;
    setBusy(a.id);
    try {
      if (cancel) await cancelDefenseAction(a.id);
      else await revertDefenseAction(a.id);
      onNotify?.({id:a.id,type:"recovery",title:name,message:cancel?"Đã hủy lệnh chưa gửi.":"Đã yêu cầu gỡ chặn. Chờ Agent xác nhận."});
      reload(v=>v+1);
    } catch(e){setError(e instanceof Error ? e.message : "Không cập nhật được lệnh.");}
    finally {setBusy("");}
  }
  async function inspect(id:string) {
    try { onIncident?.(await fetchIncidentDetail(id)); }
    catch {setError("Không tải được sự cố liên quan.");}
  }
  return <>
    <div className="page-heading">
      <h1>Tường lửa</h1>
      {history && <HistoryCleanup kind="defense" projectId={selectedProjectId}
        disabled={!!error || !!busy} onReload={()=>reload(v=>v+1)} onNotify={onNotify}
        entries={rows.filter(a =>
          ["FAILED","REVERTED","SKIPPED","SIMULATED","CANCELLED","EXPIRED"].includes(a.status) ||
          (a.status === "APPLIED" && a.action_type === "UNBLOCK_IP_NFTABLES")
        )} describe={a => ({
          title: `${a.action_type === "UNBLOCK_IP_NFTABLES" ? "Gỡ chặn" : a.action_type === "RATE_LIMIT" ? "Giới hạn" : "Chặn"} ${a.target_ip} · ${actionText(a,now)}`,
          detail: `${hostName(nodes,a.node_id)} · ${stamp(a.created_at)}`,
        })}/>}
    </div>
    <section className="ops">
    <Totals known={!!data && !error} values={[
      ["IP đang chặn",new Set(active.map(a=>a.target_ip)).size],
      ["Quy tắc hiệu lực", active.length],
      ["Đang chờ", pending.length, "warn"],
      ["Thất bại", commands.filter(a => ["FAILED","EXPIRED"].includes(a.status)).length, "crit"],
    ]}/>
    {error && <div role="alert">{error} <button className="text-button" onClick={()=>reload(v=>v+1)}>Thử lại</button></div>}
    <div className="sx-panel">
      <div className="ops-tools">
        <div className="ops-tabs">
          <button aria-pressed={!history} onClick={()=>setHistory(false)}>Đang hiệu lực</button>
          <button aria-pressed={history} onClick={()=>setHistory(true)}>Lịch sử thực thi</button>
        </div>
        <input id="ops-search" type="search" placeholder="Tìm IP hoặc máy chủ…" aria-label="Tìm IP hoặc máy chủ" value={query} onChange={e=>setQuery(e.target.value)}/>
        <HostFilter nodes={nodes} value={host} change={setHost}/>
        {history && <select aria-label="Trạng thái lệnh" value={status} onChange={e=>setStatus(e.target.value)}>
          <option value="">Tất cả trạng thái</option>
          {[...new Set([...commands.map(a=>actionText(a,now)),status])].filter(Boolean).map(s=><option key={s}>{s}</option>)}
        </select>}
        <button className="btn btn-primary" disabled={!ready.length || !data || !!error} onClick={()=>setModal(true)}>Chặn IP</button>
      </div>
      {!ready.length && <p className="ops-note">Chưa có máy chủ trực tuyến sẵn sàng thực thi nftables.</p>}
      <Records key={JSON.stringify([history,host,query,status])} rows={rows} label="Lệnh tường lửa"
        headers={["Địa chỉ IP","Máy chủ","Nguồn",history?"Tạo lúc":"Còn lại","Trạng thái","Thao tác"]}
        empty={error ? "Chưa có dữ liệu tin cậy" : !data ? "Đang tải…" : history ? "Không có lệnh phù hợp" : "Không có quy tắc đang hiệu lực trong phạm vi này"}
        render={a=>{
          const live = active.includes(a);
          const undoing = pending.some(b=>b.command_payload?.original_defense_action_id===a.id);
          const ttl = Number(a.command_payload?.duration_seconds);
          const label = a.action_type==="UNBLOCK_IP_NFTABLES"?"Gỡ chặn":a.action_type==="RATE_LIMIT"?"Giới hạn":"Chặn IP";
          const actor = a.action_type==="UNBLOCK_IP_NFTABLES" ? "Khôi phục" : a.policy_id ? "Chính sách" : "Thủ công";
          return <tr key={a.id}><td><strong>{a.target_ip}</strong><small>{label} · nftables</small></td>
            <td>{hostName(nodes,a.node_id)}</td>
            <td>{a.incident_id ? <button className="ops-link" onClick={()=>void inspect(a.incident_id!)}>{actor} · Sự cố</button> : actor}</td>
            <td>{history ? stamp(a.created_at) : Number.isFinite(expiry(a)) ? formatPolicyDuration(Math.ceil((expiry(a)-now)/1000)) : "Chưa rõ"}
              {ttl>0 && <small>Thời hạn {formatPolicyDuration(ttl)}</small>}</td>
            <td><span className={`ops-badge ${live?"ok":a.status==="FAILED"?"bad":pending.includes(a)?"warn":""}`}>{undoing?"Đang gỡ chặn":actionText(a,now)}</span>
              {a.error_message && <details><summary>Chi tiết</summary>{a.error_message}</details>}</td>
            <td>{live && !undoing ? <button className="btn btn-outline" disabled={!!busy} onClick={()=>void change(a,false)}>Gỡ chặn</button> :
              a.status==="PENDING" && a.action_type==="BLOCK_IP_NFTABLES" ? <button className="btn btn-outline" disabled={!!busy} onClick={()=>void change(a,true)}>Hủy lệnh</button> : "—"}</td>
          </tr>;
        }}/>
    </div>
    {modal && <ManualBlockModal isOpen onClose={()=>setModal(false)} nodes={ready} existingActions={commands}
      policyRevision={policyRevision} onActionCreated={a=>{
        setHistory(true);setQuery("");setStatus("");setHost("");reload(v=>v+1);
        onNotify?.({id:a.id,type:"defense",title:"Đã tạo lệnh chặn",message:"Chờ Agent xác nhận thực thi."});
      }}/>}
    </section>
  </>;
}
