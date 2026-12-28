import { useId, useState } from "react";
import { Check, KeyRound, Pencil, Server, Trash2, X } from "lucide-react";
import type { MetricSample, Node } from "../types";
import type { ResourceStatus } from "../overview";
import { createEnrollmentToken } from "../api";
import { getDefaultAgentControllerUrl } from "../agentInstall";
import {
  formatCpuUsage,
  formatDiskUsage,
  formatMemoryUsage,
  getNodeHardware,
  hasLiveResources,
  healthLabels,
  nodeLabel,
  nodeAddresses,
  nodeHealth,
  formatPercent,
  validMetric,
} from "../presentation";
import { AgentInstallSection } from "./AgentInstallSection";
import { TelemetryChart } from "./TelemetryChart";
import { Modal } from "./Modal";
import { useAgentBundleInfo } from "./useAgentBundleInfo";

interface Props {
  node: Node | null;
  resourceStatus?: ResourceStatus;
  isOpen: boolean;
  samples: MetricSample[];
  historyRequest: { loading: boolean; error: string | null } | null;
  loadHistory: (nodeId: string, limit: number) => Promise<void>;
  onClose: () => void;
  onUpdateNode?: (
    nodeId: string,
    payload: { display_name: string | null },
  ) => Promise<Node>;
  onDeleteNode?: (nodeId: string) => Promise<void>;
}
export function NodeDetailModal({
  node,
  resourceStatus,
  isOpen,
  samples,
  historyRequest,
  loadHistory,
  onClose,
  onUpdateNode,
  onDeleteNode,
}: Props) {
  const id = useId();
  const [tab, setTab] = useState<"info" | "history">("info");
  const [limit, setLimit] = useState(30);
  const [token, setToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [editName, setEditName] = useState("");
  const [editError, setEditError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const needsEnrollment = node?.status === "unenrolled";
  const { bundleInfo, bundleLoading } = useAgentBundleInfo(isOpen && needsEnrollment);

  if (!isOpen || !node) return null;
  const status = resourceStatus ?? { health: nodeHealth(node), label: healthLabels[nodeHealth(node)] };
  const activeTab = needsEnrollment ? "info" : tab;
  const selectTab = (next: typeof tab) => {
    if (loading || activeTab === next) return;
    setConfirmDelete(false);
    setTab(next);
    if (next === "history") void loadHistory(node.id, 120);
  };
  const close = () => {
    if (!loading) onClose();
  };
  const openEdit = () => {
    setEditName(node.display_name ?? "");
    setEditError(null);
    setConfirmDelete(false);
    setIsEditing(true);
  };
  const saveEdit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!onUpdateNode) return;
    const displayName = editName.trim() || null;
    try {
      setLoading(true);
      setEditError(null);
      await onUpdateNode(node.id, { display_name: displayName });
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
      setToken(await createEnrollmentToken(node.id, 1));
    } catch {
      setError("Không tạo được lệnh. Kiểm tra kết nối Controller và thử lại.");
    } finally {
      setLoading(false);
    }
  };
  return (
    <Modal className="node-detail-modal" onClose={close} labelledBy={`${id}-title`}>
      <div className="modal-header">
        <div>
          <span className="modal-eyebrow">
            <Server size={15} /> Chi tiết máy chủ
          </span>
          <h2 id={`${id}-title`}>{nodeLabel(node)}</h2>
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
      {!needsEnrollment && (
        <div className="node-detail-tabs" role="tablist" aria-label="Chi tiết máy chủ">
          {(["info", "history"] as const).map(key => (
            <button
              key={key}
              id={`${id}-${key}-tab`}
              type="button"
              className={`segmented-tab${activeTab === key ? " active" : ""}`}
              role="tab"
              aria-selected={activeTab === key}
              aria-controls={`${id}-${key}-panel`}
              tabIndex={activeTab === key ? 0 : -1}
              disabled={loading}
              onClick={() => selectTab(key)}
              onKeyDown={event => {
                if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                event.preventDefault();
                const next = event.key === "Home" ? "info" : event.key === "End" ? "history"
                  : key === "info" ? "history" : "info";
                selectTab(next);
                document.getElementById(`${id}-${next}-tab`)?.focus();
              }}
            >
              {key === "info" ? "Thông tin" : "Lịch sử tài nguyên"}
            </button>
          ))}
        </div>
      )}
      <div className="modal-body" id={`${id}-info-panel`} hidden={activeTab !== "info"}
        role={needsEnrollment ? undefined : "tabpanel"}
        aria-labelledby={needsEnrollment ? undefined : `${id}-info-tab`}>
        <div className="host-detail-summary">
          <span className={`status-badge ${status.health}`} title={status.detail}>
            <i />
            {status.label}
          </span>
          {onUpdateNode && !isEditing && (
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={openEdit}
              disabled={loading}
            >
              <Pencil size={13} />
              Đổi tên hiển thị
            </button>
          )}
        </div>
        {isEditing && (
          <form className="node-inline-edit-panel" onSubmit={(e) => void saveEdit(e)} noValidate>
            <div className="form-group">
              <label htmlFor={`${id}-name`}>Tên hiển thị</label>
              <input
                id={`${id}-name`}
                className="form-input"
                type="text"
                maxLength={60}
                value={editName}
                placeholder={node.hostname}
                onChange={(e) => {
                  setEditName(e.target.value);
                  setEditError(null);
                }}
                aria-invalid={Boolean(editError)}
                aria-describedby={editError ? `${id}-edit-err` : `${id}-hint`}
                disabled={loading}
                autoFocus
              />
              <small id={`${id}-hint`}>Để trống để dùng lại hostname của máy chủ.</small>
            </div>
            {editError && (
              <p id={`${id}-edit-err`} className="form-error" role="alert">
                {editError}
              </p>
            )}
            <div className="node-inline-edit-actions">
              <button type="submit" className="btn btn-primary btn-sm"
                disabled={loading || (editName.trim() || null) === (node.display_name ?? null)}>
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
        )}
        <dl className="detail-properties">
          <div>
            <dt>Hostname</dt>
            <dd className="font-mono">{needsEnrollment && !node.ip_address ? "Chờ Agent" : node.hostname}</dd>
          </div>
          <div>
            <dt>Mã máy chủ</dt>
            <dd className="font-mono">{node.id}</dd>
          </div>
          <div>
            <dt>Địa chỉ IP</dt>
            <dd className="font-mono">{nodeAddresses(node).join(", ") || "Chưa có IP"}</dd>
          </div>
          {node.os_info && <div><dt>Hệ điều hành</dt><dd>{node.os_info}</dd></div>}
          {node.lb_role === "lb_backend" && <div>
            <dt>IP và cổng nhận tải</dt>
            <dd className="font-mono">{node.lb_backend_ip || node.ip_address} · {node.lb_backend_port}</dd>
          </div>}
          <div>
            <dt>Phản hồi gần nhất</dt>
            <dd>
              {node.last_seen
                ? new Date(node.last_seen).toLocaleString("vi-VN")
                : "Chưa có phản hồi"}
            </dd>
          </div>
        </dl>
        {hasLiveResources(node) && (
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
        )}
        {error && <p className="form-error" role="alert">{error}</p>}
        {needsEnrollment && (
          <div className="token-section">
            <div className="token-section-header">
              <h3>
                <KeyRound size={16} aria-hidden="true" /> Cài đặt Agent
              </h3>
              <button
                type="button"
                className="btn btn-primary"
                onClick={generate}
                disabled={loading}
              >
                {loading ? "Đang tạo…" : token ? "Tạo lại lệnh" : "Tạo lệnh cài đặt"}
              </button>
            </div>
            {token && (
              <AgentInstallSection
                nodeId={node.id}
                token={token}
                controllerUrl={bundleInfo?.controller_url || getDefaultAgentControllerUrl()}
                bundleInfo={bundleInfo}
                bundleLoading={bundleLoading}
              />
            )}
          </div>
        )}
      </div>
      {!needsEnrollment && (
        <div className="modal-body node-history" id={`${id}-history-panel`}
          role="tabpanel" aria-labelledby={`${id}-history-tab`} hidden={activeTab !== "history"}>
          {activeTab === "history" && (
            <>
              <div className="node-history-controls">
                <span className={`status-badge ${status.health}`} title={status.detail}>
                  <i />{status.label}
                </span>
                <select aria-label="Số mẫu dữ liệu" value={limit}
                  onChange={event => setLimit(Number(event.target.value))}>
                  {[30, 60, 120].map(n => <option key={n} value={n}>{n} mẫu gần nhất</option>)}
                </select>
              </div>
              <TelemetryChart
                selectedNode={node}
                samples={samples.slice(-limit)}
                isLoading={Boolean(historyRequest?.loading && !samples.length)}
                error={historyRequest?.error}
                onRetry={() => void loadHistory(node.id, 120)}
              />
            </>
          )}
        </div>
      )}
      <div className="modal-actions node-detail-footer">
        {activeTab === "info" && onDeleteNode && !isEditing && (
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
