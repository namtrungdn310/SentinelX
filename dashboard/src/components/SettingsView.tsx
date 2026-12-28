import { useEffect, useState } from "react";
import { nodeLabel } from "../presentation";
import { Records } from "./Operations";
import type {
  Project,
  Node,
  PresetProfileType,
  ProjectSettings,
} from "../types";
import type { SecurityToastPayload } from "./SecurityToast";
import { TELEMETRY_PRESETS } from "../presets";
import {
  fetchProjectSettings,
  updateNodeSettings,
  updateProjectSettings,
} from "../api";
import { authService } from "../auth";

interface Props {
  settingsRevision?: number;
  selectedProjectId: string | null;
  projects: Project[];
  nodes: Node[];
  onSettingsPersisted?: (nodeIds: string[], profile: PresetProfileType, updatedAt: string) => void;
  onNotify?: (toast: SecurityToastPayload) => void;
}

const profiles = Object.keys(TELEMETRY_PRESETS) as PresetProfileType[];

function desired(n: Node) {
  const settings = n.agent_capabilities?.settings as { active_profile?: PresetProfileType } | undefined;
  const key = settings?.active_profile;
  return key && profiles.includes(key) ? key : undefined;
}

export function SettingsView({ settingsRevision, selectedProjectId, projects, nodes, onSettingsPersisted, onNotify }: Props) {
  const project = selectedProjectId || projects[0]?.id;
  const hosts = nodes.filter(n=>n.project_id===project);
  const [saved,setSaved] = useState<ProjectSettings>();
  const [error,setError] = useState("");
  const [retry,reload] = useState(0);
  const [single,setSingle] = useState(false);
  const [host,setHost] = useState("");
  const [draft,choose] = useState<PresetProfileType>();
  const [busy,setBusy] = useState(false);
  const target = hosts.find(n=>n.id===host);
  const profile = draft ?? (single && target ? desired(target) : saved?.active_profile) ?? "balanced";
  const changed = single ? target && desired(target)!==profile :
    saved?.active_profile!==profile || saved?.updated_by==="system" || hosts.some(n=>desired(n)!==profile);

  useEffect(()=>{
    if (!project || busy) return;
    let cancelled=false;
    void fetchProjectSettings(project).then(value=>{
      if (!cancelled) { setSaved(value); setError(""); }
    }).catch(()=>{ if (!cancelled) setError("Không tải được cấu hình dự án."); });
    return ()=>{cancelled=true;};
  },[settingsRevision,project,retry,busy]);

  async function save() {
    if (!project || busy || !saved || !changed || (single && !target)) return;
    if (!single && hosts.some(n=>desired(n) && desired(n)!==profile) &&
      !window.confirm(`Áp dụng “${TELEMETRY_PRESETS[profile].name}” và thay thế cài đặt riêng trên toàn bộ ${hosts.length} máy chủ?`)) return;
    setBusy(true);
    const email=authService.getCurrentUser()?.email || "operator@sentinelx.local";
    try {
      const result=single && target ? await updateNodeSettings(target.id,profile,email) : await updateProjectSettings(project,profile,email);
      if (!single) setSaved(result);
      onSettingsPersisted?.(single && target ? [target.id] : hosts.map(n=>n.id),profile,result.updated_at);
      choose(undefined);
      onNotify?.({id:"profile",type:"settings",title:"Đã lưu cấu hình",message:"Theo dõi xác nhận của Agent trong bảng máy chủ."});
    } catch(e) { window.alert(e instanceof Error?e.message:"Không lưu được cấu hình."); }
    finally {setBusy(false);}
  }

  return <section className="ops">
    {error && <div role="alert">{error} <button className="text-button" onClick={()=>reload(v=>v+1)}>Thử lại</button></div>}
    <section className="sx-panel">
      <div className="ops-tools"><h2>Giám sát máy chủ</h2>
        {saved && <span>Mặc định dự án · {TELEMETRY_PRESETS[saved.active_profile].name}</span>}
      </div>
      <Records rows={hosts} label="Cấu hình giám sát từng máy" headers={["Máy chủ","Cấu hình đã lưu","Lấy mẫu","Cửa sổ / bước mạng","Đồng bộ"]}
        empty="Chưa có máy chủ. Cấu hình dự án sẽ áp dụng cho máy mới."
        render={n=>{
          const key=desired(n);
          const preset=key && TELEMETRY_PRESETS[key];
          const actual=n.agent_capabilities?.running_cadence as {telemetry:number; window:number; step:number} | undefined;
          const offline=n.status!=="online";
          const matches=actual && preset && actual.telemetry===preset.telemetry_interval_seconds &&
            actual.window===preset.network_window_seconds && actual.step===preset.network_step_seconds;
          const state=n.status==="unenrolled"?"Chờ đăng ký":offline?"Mất kết nối":!actual?"Chưa có xác nhận":!preset?"Theo Agent":matches?"Đã đồng bộ":"Chờ áp dụng";
          const network=(n.agent_capabilities?.runtime_status as {network?:string})?.network;
          return <tr key={n.id}><td><strong>{nodeLabel(n)}</strong></td><td>{preset?.name??"Mặc định Agent"}
            {preset && !matches && <small>{preset.telemetry_interval_seconds}s · mạng {preset.network_window_seconds}s / {preset.network_step_seconds}s</small>}</td>
            <td>{actual && !offline ? actual.telemetry+" giây" : "—"}</td>
            <td>{actual && !offline ? `${actual.window}s / ${actual.step}s` : "—"}
              {!offline && network && network!=="ready" && <small>{network==="disabled"?"Đã tắt thu thập":"Chưa sẵn sàng"}</small>}</td>
            <td><span className={`ops-badge ${offline?"warn":matches?"ok":""}`}>{state}</span></td></tr>;
        }}/>
    </section>
    <section className="sx-panel">
      <fieldset className="ops-scope" disabled={busy}>
        <legend>Áp dụng cho</legend>
        <label><input type="radio" name="scope" checked={!single} onChange={()=>{setSingle(false);choose(undefined);}}/>Toàn dự án</label>
        <label><input type="radio" name="scope" checked={single} disabled={!hosts.length} onChange={()=>{setSingle(true);choose(undefined);}}/>Một máy chủ</label>
        {single && <select aria-label="Máy chủ áp dụng" value={host} onChange={e=>{setHost(e.target.value);choose(undefined);}}>
          <option value="">Chọn máy chủ</option>{hosts.map(n=><option key={n.id} value={n.id}>{nodeLabel(n)}</option>)}
        </select>}
      </fieldset>
      <div className="ops-presets">{profiles.map(key=>{
        const p=TELEMETRY_PRESETS[key];
        return <label key={key}>
          <input type="radio" name="profile" disabled={busy} checked={key===profile} onChange={()=>choose(key)}/>
          <strong>{p.name}</strong><span>Lấy mẫu mỗi {p.telemetry_interval_seconds} giây</span>
          <span>Cửa sổ mạng {p.network_window_seconds} giây · bước {p.network_step_seconds} giây</span>
        </label>;
      })}</div>
      <div className="ops-tools"><span>{single?"Chỉ thay đổi máy được chọn.":"Thay thế cấu hình của mọi máy hiện tại và đặt mặc định cho máy mới."}</span>
        <button className="btn btn-primary" disabled={busy || !changed || !saved || !!error} onClick={()=>void save()}>{busy?"Đang lưu…":"Lưu thay đổi"}</button>
      </div>
    </section>
  </section>;
}
