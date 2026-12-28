import { useEffect, useState } from "react";
import { Pencil } from "lucide-react";
import { fetchPolicies, fetchWhitelist, fetchProtections, updatePolicy, deleteWhitelist } from "../api";
import { formatPolicyDuration } from "../presentation";
import { localAddresses, systemAddresses } from "../protectedAddresses";
import { automaticEnabled, automaticRule, condition, networkRule, toggleAutomatic } from "../policyRules";
import type { DefensePolicy, IPWhitelist, Node, Project } from "../types";
import { AddWhitelistModal } from "./AddWhitelistModal";
import { EditPolicyModal } from "./EditPolicyModal";
import type { SecurityToastPayload } from "./SecurityToast";
import { Records } from "./Operations";

type Tab = "policies" | "whitelist";

function AddressRole({ role }: { role: string }) {
  const [name, ...detail] = role.split(" · ");
  return <><strong>{name}</strong>{detail.length > 0 && <small>{detail.join(" · ")}</small>}</>;
}

interface Props {
  policyRevision?: number;
  selectedProjectId: string | null;
  projects: Project[];
  nodes?: Node[];
  initialTab?: Tab;
  onNotify?: (toast: SecurityToastPayload) => void;
  initialPolicies?: DefensePolicy[];
  initialWhitelist?: IPWhitelist[];
}

export function PoliciesView({ selectedProjectId, policyRevision, projects, nodes=[], initialTab="policies",
  initialPolicies, initialWhitelist, onNotify }: Props) {
  const project = selectedProjectId || projects[0]?.id;
  const [tab,setTab] = useState(initialTab);
  const [policies,setPolicies] = useState(initialPolicies);
  const [safe,setSafe] = useState(initialWhitelist);
  const [system,setSystem] = useState<Record<string,string[]>>({});
  const [editing,edit] = useState<DefensePolicy|null>(null);
  const [adding,add] = useState(false);
  const [busy,setBusy] = useState(false);
  const [revision,reload] = useState(0);
  const [error,setError] = useState("");
  const [query,setQuery] = useState("");
  useEffect(()=>{
    if (!project || busy) return;
    let cancelled=false;
    void Promise.all([fetchPolicies(project),fetchWhitelist(project),fetchProtections(project)]).then(([rules,list,protectedIPs])=>{
      if (cancelled) return;
      setPolicies(rules); setSafe(list); setSystem(protectedIPs); setError("");
    }).catch(()=>{if (!cancelled) setError("Không đồng bộ được chính sách và danh sách an toàn.");});
    return ()=>{cancelled=true;};
  },[policyRevision,project,revision,busy]);

  function saved(message:string) {
    onNotify?.({id:"policies",type:"settings",title:"Chính sách bảo vệ",message});
    reload(v=>v+1);
  }
  async function mutate(operation:()=>Promise<unknown>, message:string) {
    setBusy(true);
    try { await operation(); saved(message); }
    catch(e) { window.alert(e instanceof Error ? e.message : "Không lưu được thay đổi."); }
    finally {setBusy(false);}
  }
  function group(network:boolean) {
    const rows=(policies??[]).filter(p=>networkRule(p.event_type)===network).sort((a,b)=>(a.priority??100)-(b.priority??100));
    const configurable = rows.filter(automaticRule);
    const title=network?"Mạng":"Tài nguyên";
    if (!rows.length) return null;
    return <section className="sx-panel">
      <div className="ops-tools"><h2>{title}</h2><span>{configurable.filter(automaticEnabled).length}/{configurable.length} đang bật</span></div>
      <Records rows={rows} label={title} empty="" headers={["Chính sách","Phản ứng",...(network?["Thời hạn chặn"]:[]),"Thời gian nghỉ","Tự động","Sửa"]}
        render={p=>{
          const rule = automaticRule(p);
          const active = automaticEnabled(p);
          const supported = !!rule || p.action_type === "ALERT_ONLY";
          const change = active ? "Tắt" : "Bật";
          return <tr key={p.id}>
            <td><strong>{p.name}</strong><details><summary>Điều kiện phát hiện</summary>{condition(p.event_type)}{rule?.hint && <p>{rule.hint}</p>}</details></td>
            <td>{!supported ? "Chưa hỗ trợ" : active ? rule?.label : "Chỉ cảnh báo"}</td>
            {network && <td>{active ? formatPolicyDuration(p.block_duration_seconds) : "—"}</td>}
            <td>{p.cooldown_seconds?formatPolicyDuration(p.cooldown_seconds):"Không nghỉ"}</td>
            <td>{rule ? <button role="switch" aria-checked={active} className="ops-switch" aria-label={`Tự động xử lý ${p.name}`}
              disabled={busy || !!error}
              onClick={()=>{
                const impact = active ? "Hệ thống vẫn ghi nhận cảnh báo." : rule.label + ". " + rule.hint;
                if (window.confirm(`${change} tự động xử lý “${p.name}”?\n${impact}`)) {
                  void mutate(async () => {
                    const updated = await updatePolicy(p.id, toggleAutomatic(p));
                    setPolicies(current => current?.map(row => row.id === updated.id ? updated : row));
                  }, `Đã ${change.toLowerCase()} tự động xử lý · ${p.name}`);
                }
              }}><i/>{active?"Bật":"Tắt"}</button> : "—"}</td>
            <td><button className="icon-button" disabled={!supported || busy || !!error} aria-label={`Chỉnh sửa chính sách ${p.name}`}
              onClick={()=>edit(p)}><Pencil size={15}/></button></td>
          </tr>;
        }}/>
    </section>;
  }
  const fixed = systemAddresses(system);
  const roles = new Map(fixed.map(row=>[row.addresses[0],row.role]));
  const entries = [...fixed,...localAddresses(nodes)];
  const matches = (...values: (string|null|undefined)[]) =>
    values.join(" ").toLowerCase().includes(query.trim().toLowerCase());
  return <section className="ops">
    <div className="ops-tabs">
      <button aria-pressed={tab==="policies"} onClick={()=>setTab("policies")}>Chính sách tự động</button>
      <button aria-pressed={tab==="whitelist"} onClick={()=>setTab("whitelist")}>Danh sách an toàn</button>
    </div>
    {error && <div role="alert">{error} <button className="text-button" onClick={()=>reload(v=>v+1)}>Thử lại</button></div>}
    {tab==="policies" ? <>
      {group(true)}{group(false)}
      {!policies?.length && !error && <div className="sx-panel ops-empty empty-state-card">{policies?"Dự án chưa có chính sách.":"Đang tải…"}</div>}
      <p className="ops-note">Khi tắt tự động, hệ thống vẫn ghi nhận sự cố và cảnh báo. <a href="#events">Nhật ký thay đổi</a></p>
    </> : <>
      <section className="sx-panel project-addresses">
        <div className="ops-tools"><h2>Địa chỉ an toàn của dự án</h2>
          <input id="ops-search" type="search" aria-label="Tìm địa chỉ an toàn" placeholder="Tìm IP, máy chủ, vai trò…" value={query} onChange={e=>setQuery(e.target.value)}/>
          <button className="btn btn-primary" disabled={!safe || busy || !!error} onClick={()=>add(true)}>Thêm địa chỉ</button>
        </div>
        <Records label="Danh sách an toàn" key={query} rows={(safe??[]).filter(i=>matches(i.cidr,i.description,roles.get(i.cidr)))}
          headers={["IP / CIDR","Mô tả","Thao tác"]} empty={safe?"Không có địa chỉ phù hợp":"Chưa có dữ liệu"}
          render={i=><tr key={i.id}><td>{i.cidr}{roles.has(i.cidr) && <small>Cũng được hệ thống bảo vệ</small>}</td>
            <td>{roles.has(i.cidr) ? <AddressRole role={roles.get(i.cidr)!}/> : i.description || "—"}
              {roles.has(i.cidr) && i.description && i.description !== roles.get(i.cidr)
                && i.description !== "Level 2 controller / VM administration" && <small>{i.description}</small>}</td>
            <td><button className="text-button" disabled={busy || !!error} onClick={()=>{
              const notice = roles.has(i.cidr) ? "\nHệ thống vẫn bảo vệ địa chỉ này trên tất cả máy chủ." : "";
              if(window.confirm(`Xóa ${i.cidr} khỏi danh sách an toàn của dự án?${notice}`))
                void mutate(()=>deleteWhitelist(i.id),`Đã xóa ${i.cidr}`);
            }}>Xóa</button></td></tr>}/>
      </section>
      <section className="sx-panel protected-addresses">
        <div className="ops-tools"><h2>Địa chỉ hệ thống bảo vệ</h2><span>Chỉ đọc</span></div>
        <Records label="Địa chỉ hệ thống" key={query}
          rows={entries.filter(row=>matches(row.role,row.scope,...row.addresses))}
          headers={["IP / CIDR","Địa chỉ dùng cho","Được bảo vệ trên"]}
          empty={query.trim()?"Không có địa chỉ phù hợp":"Chưa có địa chỉ hệ thống"}
          render={row=><tr key={row.key}>
            <td>{row.addresses.map(ip=><span key={ip}>{ip}</span>)}</td>
            <td><AddressRole role={row.role}/></td><td>{row.scope}</td>
          </tr>}/>
        <p className="ops-note">Xóa địa chỉ ở bảng trên vẫn giữ nguyên quy tắc bảo vệ ở bảng này.</p>
      </section>
    </>}
    {editing && <EditPolicyModal isOpen policy={editing} onClose={()=>edit(null)} onPolicyUpdated={p=>saved("Đã lưu · "+p.name)}/>}
    {adding && project && <AddWhitelistModal isOpen projectId={project} existingWhitelist={safe} onClose={()=>add(false)}
      onWhitelistCreated={i=>saved("Đã thêm "+i.cidr)}/>}
  </section>;
}
