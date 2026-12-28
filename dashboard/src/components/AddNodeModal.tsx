import { useId, useState } from "react";
import { ArrowRight, CheckCircle2, Server, X } from "lucide-react";
import type { Node, Project } from "../types";
import { provisionNode } from "../api";
import { agentSetupError, getDefaultAgentControllerUrl } from "../agentInstall";
import { getNodeHardware, nodeAddresses } from "../presentation";
import { AgentInstallSection } from "./AgentInstallSection";
import { Modal } from "./Modal";
import { useAgentBundleInfo } from "./useAgentBundleInfo";

interface Props {
  projects: Project[];
  nodes?: Node[];
  selectedProjectId: string | null;
  isOpen: boolean;
  onClose: () => void;
  onNodeCreated: (node: Node) => void;
}

export function AddNodeModal({
  projects, nodes = [], selectedProjectId, isOpen, onClose, onNodeCreated,
}: Props) {
  const id = useId();
  const [projectId, setProjectId] = useState(selectedProjectId || projects[0]?.id || "");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<Awaited<ReturnType<typeof provisionNode>> | null>(null);
  const { bundleInfo, bundleLoading } = useAgentBundleInfo(isOpen);
  if (!isOpen) return null;
  const controllerUrl = bundleInfo?.controller_url || getDefaultAgentControllerUrl();
  const problem = bundleLoading ? null : agentSetupError(controllerUrl, bundleInfo);
  const live = result && nodes.find(n => n.id === result.node.id && n.status !== "unenrolled");
  const hardware = live && getNodeHardware(live);
  const close = () => { if (!busy) onClose(); };
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || !projectId || bundleLoading || problem || result) return;
    setBusy(true);
    setError("");
    try {
      const created = await provisionNode(projectId, name);
      setResult(created);
      onNodeCreated(created.node);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Không thể tạo lệnh cài đặt. Hãy thử lại.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal onClose={close} labelledBy={id} className="sx-enroll">
      <div className="modal-header">
        <div>
          <span className="modal-eyebrow"><Server size={15} /> {projects.find(p => p.id === projectId)?.name}</span>
          <h2 id={id}>{live ? "Đã đăng ký máy chủ" : result ? "Cài Agent trên máy chủ" : "Thêm máy chủ Linux"}</h2>
        </div>
        <button className="icon-button" aria-label="Đóng" onClick={close} disabled={busy}><X size={18} /></button>
      </div>
      {!result ? (
        <form onSubmit={submit}>
          <div className="modal-body">
            {!selectedProjectId && (
              <label className="form-group">Dự án
                <select required className="form-input" value={projectId} onChange={e => setProjectId(e.target.value)}>
                  {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </label>
            )}
            <label className="form-group">Tên hiển thị
              <input className="form-input" data-autofocus maxLength={60} value={name} disabled={busy}
                placeholder="Mặc định dùng hostname của máy" onChange={e => setName(e.target.value)} />
            </label>
            <div className="sx-enroll-note">
              <strong>Linux · systemd</strong>
              <p>Dán lệnh cài đặt vào terminal của máy cần giám sát. Agent sẽ tự gửi hostname, IP, hệ điều hành và cấu hình phần cứng.</p>
              <p>Chọn IP và cổng dịch vụ sau trong mục Cân bằng tải nếu muốn máy nhận yêu cầu.</p>
            </div>
            {(error || problem) && <p className="form-error" role="alert">{error || problem}</p>}
          </div>
          <div className="modal-actions">
            <button type="button" className="btn btn-outline" disabled={busy} onClick={close}>Hủy</button>
            <button className="btn btn-primary" disabled={!projectId || busy || bundleLoading || !!problem}>
              {busy ? "Đang tạo…" : bundleLoading ? "Đang kiểm tra gói Agent…" : "Tạo lệnh cài đặt"} <ArrowRight size={16} />
            </button>
          </div>
        </form>
      ) : (
        <>
          <div className="modal-body" aria-live="polite">
            {live ? (
              <>
                <strong className="sx-enroll-state"><CheckCircle2 size={18} /> {live.hostname} · {live.status === "online" ? "Đã kết nối" : "Mất kết nối"}</strong>
                <dl className="detail-properties">
                  <div><dt>Địa chỉ IP</dt><dd>{nodeAddresses(live).join(", ") || "Chưa có IP"}</dd></div>
                  {live.os_info && <div><dt>Hệ điều hành</dt><dd>{live.os_info}</dd></div>}
                  {hardware?.cpuCores && <div><dt>CPU</dt><dd>{hardware.cpuCores} vCPU</dd></div>}
                  {hardware?.totalMemoryBytes && <div><dt>RAM</dt><dd>{(hardware.totalMemoryBytes / 2 ** 30).toFixed(1)} GB</dd></div>}
                </dl>
              </>
            ) : (
              <>
                <strong>Đang chờ Agent kết nối{name.trim() ? ` · ${name.trim()}` : ""}</strong>
                <AgentInstallSection nodeId={result.node.id} token={result.token} controllerUrl={controllerUrl}
                  bundleInfo={bundleInfo} expiresAt={result.expiresAt} />
              </>
            )}
          </div>
          <div className="modal-actions">
            <button className="btn btn-outline" onClick={close}>{live ? "Xong" : "Đóng"}</button>
          </div>
        </>
      )}
    </Modal>
  );
}
