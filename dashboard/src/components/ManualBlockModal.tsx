import { useEffect, useId, useMemo, useState } from "react";
import { CheckCircle2, Flame, ShieldAlert, X } from "lucide-react";
import type { DefenseAction, IPWhitelist, Node } from "../types";
import { createManualDefenseAction, fetchWhitelist, fetchProtections } from "../api";
import { nodeLabel, validateManualBlockIp } from "../presentation";
import { systemAddresses } from "../protectedAddresses";
import { Modal } from "./Modal";

interface Props {
  policyRevision?: number;
  isOpen: boolean;
  onClose: () => void;
  nodes: Node[];
  existingActions?: DefenseAction[];
  onActionCreated: (action: DefenseAction) => void;
}

export function ManualBlockModal({
  policyRevision = 0,
  isOpen,
  onClose,
  nodes,
  existingActions = [],
  onActionCreated,
}: Props) {
  const id = useId();
  const [nodeId, setNodeId] = useState(nodes[0]?.id || "");
  const [targetIp, setTargetIp] = useState("");
  const [durationMinutes, setDurationMinutes] = useState(30);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [safe, setSafe] = useState<{key:string; items:IPWhitelist[] | null}>();

  const effectiveNodeId = nodes.some((n) => n.id === nodeId) ? nodeId : "";
  const selectedNode = useMemo(
    () => nodes.find((n) => n.id === effectiveNodeId),
    [nodes, effectiveNodeId],
  );
  const projectId = selectedNode?.project_id ?? nodes[0]?.project_id ?? null;

  const key = projectId + "/" + policyRevision;
  const effectiveWhitelist = safe?.key === key ? safe.items : undefined;

  useEffect(() => {
    if (!isOpen || !projectId) return;
    let cancelled = false;
    void Promise.all([fetchWhitelist(projectId),fetchProtections(projectId)])
      .then(([items, system]) => {
        const protectedIPs = systemAddresses(system).map(({key,addresses,role})=>({
          id:key, cidr:addresses[0], project_id:projectId, description:role, created_at:"",
        }));
        if (!cancelled) setSafe({ key,items:[...protectedIPs,...items] });
      })
      .catch(() => {
        if (!cancelled) setSafe({ key,items:null });
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, projectId, key]);

  const ipCheck = useMemo(
    () => !effectiveWhitelist ? { valid:false, status:"invalid", message:effectiveWhitelist===null ?
      "Không tải được danh sách an toàn. Hãy đóng và mở lại biểu mẫu." : "Đang kiểm tra danh sách an toàn…" }
      : validateManualBlockIp(targetIp, selectedNode, effectiveWhitelist, existingActions),
    [targetIp, selectedNode, effectiveWhitelist, existingActions],
  );

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!effectiveNodeId) {
      setError("Vui lòng chọn máy chủ áp dụng");
      return;
    }
    if (!ipCheck.valid) {
      setError(ipCheck.message);
      return;
    }

    if (!selectedNode || !window.confirm(`Chặn ${targetIp.trim()} trên ${nodeLabel(selectedNode)} trong ${durationMinutes} phút?`)) return;
    setLoading(true);
    setError(null);
    try {
      const durationSeconds = Math.max(60, Math.min(86400, durationMinutes * 60));
      const res = await createManualDefenseAction({
        node_id: effectiveNodeId,
        action_type: "BLOCK_IP_NFTABLES",
        target_ip: targetIp.trim(),
        command_payload: {
          duration_seconds: durationSeconds,
          target: targetIp.trim(),
        },
      });
      onActionCreated(res);
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Lỗi gửi lệnh chặn IP");
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal onClose={onClose} labelledBy={`${id}-title`} className="manual-block-modal">
      <div className="modal-header">
        <div>
          <span className="modal-eyebrow">
            <Flame size={15} style={{ color: "var(--status-crit)" }} /> Tường lửa nftables
          </span>
          <h2 id={`${id}-title`}>Thực thi chặn IP thủ công</h2>
        </div>
        <button
          className="icon-button"
          aria-label="Đóng biểu mẫu chặn IP"
          onClick={onClose}
          disabled={loading}
        >
          <X size={18} />
        </button>
      </div>

      <form onSubmit={handleSubmit}>
        <div className="modal-body">
          {error && (
            <div className="form-error" role="alert">
              <ShieldAlert size={15} />
              <span>{error}</span>
            </div>
          )}

          <div className="form-group">
            <label htmlFor={`${id}-ip`}>IP cần chặn (IPv4 hoặc IPv6)</label>
            <input
              id={`${id}-ip`}
              type="text"
              className="font-mono"
              placeholder="ví dụ: 203.0.113.195 hoặc 2001:db8::1"
              value={targetIp}
              onChange={(e) => {
                setTargetIp(e.target.value);
                if (error) setError(null);
              }}
              aria-invalid={ipCheck.status === "invalid"}
              disabled={loading}
              data-autofocus
            />
            {ipCheck.status === "empty" ? (
              <small className="field-hint">{ipCheck.message}</small>
            ) : (
              <div
                className={`ip-check-feedback ${
                  ipCheck.valid ? "is-valid" : "is-invalid"
                }`}
                role={ipCheck.valid ? "status" : "alert"}
              >
                {ipCheck.valid ? <CheckCircle2 size={14} /> : <ShieldAlert size={14} />}
                <span>{ipCheck.message}</span>
              </div>
            )}
          </div>

          <div className="form-group">
            <label htmlFor={`${id}-node`}>Máy chủ áp dụng</label>
            <select
              id={`${id}-node`}
              value={effectiveNodeId}
              onChange={(e) => setNodeId(e.target.value)}
              disabled={loading || nodes.length === 0}
            >
              {!effectiveNodeId && <option value="">Chọn máy chủ sẵn sàng</option>}
              {nodes.map((n) => (
                <option key={n.id} value={n.id}>
                  {nodeLabel(n)} · {n.ip_address}
                </option>
              ))}
            </select>
          </div>

          <div className="form-group">
            <label htmlFor={`${id}-duration`}>Thời gian chặn IP</label>
            <select
              id={`${id}-duration`}
              value={durationMinutes}
              onChange={(e) => setDurationMinutes(Number(e.target.value))}
              disabled={loading}
            >
              <option value={5}>5 phút</option>
              <option value={15}>15 phút</option>
              <option value={30}>30 phút</option>
              <option value={60}>1 giờ</option>
              <option value={360}>6 giờ</option>
              <option value={1440}>24 giờ (tối đa)</option>
            </select>
          </div>
        </div>

        <div className="modal-actions">
          <button
            type="button"
            className="btn btn-outline"
            onClick={onClose}
            disabled={loading}
          >
            Hủy bỏ
          </button>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={loading || !effectiveNodeId || !ipCheck.valid}
          >
            <Flame size={16} />
            {loading ? "Đang gửi lệnh..." : "Gửi lệnh chặn"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

