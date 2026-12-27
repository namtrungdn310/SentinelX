import { useId, useState } from "react";
import { Activity, Check, KeyRound, Pencil, Server, Trash2, X } from "lucide-react";
import type { Node } from "../types";
import { createEnrollmentToken } from "../api";
import { getDefaultAgentControllerUrl } from "../agentInstall";
import {
  formatCpuUsage,
  formatDiskUsage,
  formatMemoryUsage,
  getNodeHardware,
  healthLabels,
  isValidIpLiteral,
  nodeHealth,
  formatPercent,
  validMetric,
} from "../presentation";
import { AgentInstallSection } from "./AgentInstallSection";
import { Modal } from "./Modal";
import { useAgentBundleInfo } from "./useAgentBundleInfo";

interface Props {
  node: Node | null;
  isOpen: boolean;
  onClose: () => void;
  onInspectMetrics?: (node: Node) => void;
  onUpdateNode?: (
    nodeId: string,
    payload: { hostname?: string; ip_address?: string },
  ) => Promise<Node>;
  onDeleteNode?: (nodeId: string) => Promise<void>;
}
export function NodeDetailModal({
  node,
  isOpen,
  onClose,
  onInspectMetrics,
  onUpdateNode,
  onDeleteNode,
}: Props) {
  const id = useId();
  const [token, setToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [controllerUrl, setControllerUrl] = useState(getDefaultAgentControllerUrl);
  const [isEditing, setIsEditing] = useState(false);
  const [editHostname, setEditHostname] = useState(node?.hostname ?? "");
  const [editIp, setEditIp] = useState(node?.ip_address ?? "");
  const [editError, setEditError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const { bundleInfo, bundleLoading } = useAgentBundleInfo(Boolean(isOpen && node));

  if (!isOpen || !node) return null;
  const close = () => {
    if (!loading) onClose();
  };
  const openEdit = () => {
    setEditHostname(node.hostname);
    setEditIp(node.ip_address);
    setEditError(null);
    setConfirmDelete(false);
    setIsEditing(true);
  };
  const saveEdit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!onUpdateNode) return;
    const trimmedHost = editHostname.trim();
    const trimmedIp = editIp.trim();
    if (!trimmedHost) {
      setEditError("Hostname không được để trống.");
      return;
    }
    if (!isValidIpLiteral(trimmedIp)) {
      setEditError("Địa chỉ IP không hợp lệ (nhập địa chỉ IPv4 hoặc IPv6 cụ thể).");
      return;
    }
    try {
      setLoading(true);
      setEditError(null);
      await onUpdateNode(node.id, { hostname: trimmedHost, ip_address: trimmedIp });
      setIsEditing(false);
    } catch (cause) {
      setEditError(
        cause instanceof Error ? cause.message : "Không thể lưu thông tin máy chủ.",
      );
    } finally {
      setLoading(false);
    }
  };
  const handleDelete = async () => {
    if (!onDeleteNode) return;
    try {
      setLoading(true);
      setError(null);
      await onDeleteNode(node.id);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Không thể xóa máy chủ.");
      setConfirmDelete(false);
    } finally {
      setLoading(false);
    }
  };
  const generate = async () => {
    try {
      setLoading(true);
      setError(null);
      setToken(await createEnrollmentToken(node.id, 24));
    } catch {
      setError("Không cấp được token. Kiểm tra kết nối Controller và thử lại.");
    } finally {
      setLoading(false);
    }
  };
  const runtime = node.agent_capabilities?.runtime_status as Record<string, unknown> | undefined;
  const readinessLabel = (value: unknown) => ({
    ready: "Sẵn sàng", starting: "Đang khởi động", disabled: "Đã tắt", degraded: "Cần kiểm tra",
  })[String(value)] ?? "Chưa có báo cáo";
  return (
    <Modal onClose={close} labelledBy={`${id}-title`}>
      <div className="modal-header">
        <div>
          <span className="modal-eyebrow">
            <Server size={15} /> Chi tiết máy chủ
          </span>
          <h2 id={`${id}-title`}>{node.hostname}</h2>
        </div>
        <button
          className="icon-button"
          aria-label="Đóng chi tiết máy chủ"
          onClick={close}
          disabled={loading}
        >
          <X size={19} />
        </button>
      </div>
      <div className="modal-body">
        <section className="feedback-banner" aria-label="Khả năng vận hành Agent">
          <div>
            <strong>Khả năng vận hành Agent</strong>
            <p>Tài nguyên: {readinessLabel(runtime?.resource)} · Capture: {readinessLabel(runtime?.network)} · Firewall: {readinessLabel(runtime?.executor)}</p>
            {runtime?.network === "degraded" && (
              <p>Capture gặp lỗi ({String(runtime.network_error ?? "không xác định")}). Kiểm tra interface, libpcap và quyền service.</p>
            )}
            <p>Heartbeat xác nhận kết nối. Firewall cần chế độ nftables và báo sẵn sàng.</p>
          </div>
        </section>
        <div className="host-detail-summary">
          <span className={`status-badge ${nodeHealth(node)}`}>
            <i />
            {healthLabels[nodeHealth(node)]}
          </span>
          {onUpdateNode && !isEditing && (
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={openEdit}
              disabled={loading}
            >
              <Pencil size={13} />
              Sửa Hostname / IP
            </button>
          )}
        </div>
        {isEditing ? (
          <form className="node-inline-edit-panel" onSubmit={(e) => void saveEdit(e)} noValidate>
            <div className="node-inline-edit-grid">
              <div className="form-group">
                <label htmlFor={`${id}-edit-host`}>Hostname</label>
                <input
                  id={`${id}-edit-host`}
                  className="form-input"
                  type="text"
                  maxLength={36}
                  value={editHostname}
                  onChange={(e) => setEditHostname(e.target.value)}
                  aria-invalid={Boolean(editError)}
                  aria-describedby={editError ? `${id}-edit-err` : undefined}
                  disabled={loading}
                  required
                />
              </div>
              <div className="form-group">
                <label htmlFor={`${id}-edit-ip`}>Địa chỉ IP (LAN / Tailscale)</label>
                <input
                  id={`${id}-edit-ip`}
                  className="form-input font-mono"
                  type="text"
                  maxLength={45}
                  value={editIp}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setEditIp(nextVal);
                    if (editError && isValidIpLiteral(nextVal.trim())) {
                      setEditError(null);
                    }
                  }}
                  onBlur={() => {
                    const trimmed = editIp.trim();
                    if (trimmed && !isValidIpLiteral(trimmed)) {
                      setEditError("Địa chỉ IP không hợp lệ (nhập địa chỉ IPv4 hoặc IPv6 cụ thể).");
                    }
                  }}
                  aria-invalid={Boolean(editError)}
                  aria-describedby={editError ? `${id}-edit-err` : undefined}
                  disabled={loading}
                  required
                />
              </div>
            </div>
            {editError && (
              <p id={`${id}-edit-err`} className="form-error" role="alert">
                {editError}
              </p>
            )}
            <div className="node-inline-edit-actions">
              <button type="submit" className="btn btn-primary btn-sm" disabled={loading}>
                <Check size={14} />
                {loading ? "Đang lưu…" : "Lưu thay đổi"}
              </button>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={() => {
                  setIsEditing(false);
                  setEditError(null);
                }}
                disabled={loading}
              >
                Hủy
              </button>
            </div>
          </form>
        ) : (
          <dl className="detail-properties">
            <div>
              <dt>Mã máy chủ</dt>
              <dd className="font-mono">{node.id}</dd>
            </div>
            <div>
              <dt>Địa chỉ IP</dt>
              <dd className="font-mono">{node.ip_address}</dd>
            </div>
            <div>
              <dt>Phản hồi gần nhất</dt>
              <dd>
                {node.last_seen
                  ? new Date(node.last_seen).toLocaleString("vi-VN")
                  : "Chưa có phản hồi"}
              </dd>
            </div>
          </dl>
        )}
        <div className="detail-resource-grid">
          <div>
            <span>CPU</span>
            <strong className="font-mono">{formatPercent(node.latestCpu)}</strong>
            {validMetric(node.latestCpu) && getNodeHardware(node).cpuCores !== undefined && (
              <small>{formatCpuUsage(node.latestCpu, getNodeHardware(node).cpuCores)}</small>
            )}
          </div>
          <div>
            <span>Bộ nhớ RAM</span>
            <strong className="font-mono">{formatPercent(node.latestMemory)}</strong>
            {validMetric(node.latestMemory) && getNodeHardware(node).totalMemoryBytes !== undefined && (
              <small>{formatMemoryUsage(node.latestMemory, getNodeHardware(node).totalMemoryBytes)}</small>
            )}
          </div>
          <div>
            <span>Dung lượng ổ đĩa</span>
            <strong className="font-mono">{formatPercent(node.latestDisk)}</strong>
            {validMetric(node.latestDisk) ? (
              getNodeHardware(node).totalDiskBytes !== undefined && (
                <small>{formatDiskUsage(node.latestDisk, getNodeHardware(node).totalDiskBytes)}</small>
              )
            ) : (
              <small>Không có dữ liệu ổ đĩa</small>
            )}
          </div>
        </div>
        <div className="token-section">
          <div className="token-section-header">
            <h3>
              <KeyRound size={16} /> Token đăng ký Agent
            </h3>
            <button
              type="button"
              className="btn btn-primary"
              onClick={generate}
              disabled={loading}
            >
              {loading ? "Đang cấp token…" : token ? "Cấp lại token" : "Tạo token"}
            </button>
          </div>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          {token && (
            <AgentInstallSection
              nodeId={node.id}
              token={token}
              controllerUrl={controllerUrl}
              onControllerUrlChange={setControllerUrl}
              bundleInfo={bundleInfo}
              bundleLoading={bundleLoading}
            />
          )}
        </div>
      </div>
      <div className="modal-actions node-detail-footer">
        {onDeleteNode && (
          <div className="node-delete-zone">
            {confirmDelete ? (
              <>
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  onClick={() => void handleDelete()}
                  disabled={loading}
                >
                  <Trash2 size={14} />
                  {loading ? "Đang xóa…" : "Xác nhận xóa"}
                </button>
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  onClick={() => setConfirmDelete(false)}
                  disabled={loading}
                >
                  Hủy
                </button>
              </>
            ) : (
              <button
                type="button"
                className="btn btn-outline btn-sm node-delete-trigger"
                onClick={() => setConfirmDelete(true)}
                disabled={loading}
              >
                <Trash2 size={14} />
                Xóa máy chủ
              </button>
            )}
          </div>
        )}
        <div className="node-detail-main-actions">
          {onInspectMetrics && (
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => onInspectMetrics(node)}
              disabled={loading}
            >
              <Activity size={15} />
              Xem mẫu dữ liệu
            </button>
          )}
          <button
            type="button"
            className="btn btn-outline"
            onClick={close}
            disabled={loading}
          >
            Đóng chi tiết
          </button>
        </div>
      </div>
    </Modal>
  );
}
