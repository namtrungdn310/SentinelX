import { useId, useState } from "react";
import { Check, ShieldAlert, Sliders, X } from "lucide-react";
import type { DefensePolicy } from "../types";
import { updatePolicy } from "../api";
import { Modal } from "./Modal";

interface Props {
  isOpen: boolean;
  onClose: () => void;
  policy: DefensePolicy | null;
  onPolicyUpdated: (updated: DefensePolicy) => void;
}

function isNetworkEventType(eventType: string): boolean {
  return /flood|scan|traffic/.test(eventType);
}

function resolveInitialAction(policy: DefensePolicy): string {
  return isNetworkEventType(policy.event_type) && policy.action_type === "BLOCK_IP_NFTABLES"
    ? "BLOCK_IP_NFTABLES" : "ALERT_ONLY";
}

export function EditPolicyModal({
  isOpen,
  onClose,
  policy,
  onPolicyUpdated,
}: Props) {
  if (!isOpen || !policy) return null;

  return (
    <EditPolicyModalForm
      key={policy.id}
      onClose={onClose}
      policy={policy}
      onPolicyUpdated={onPolicyUpdated}
    />
  );
}

function EditPolicyModalForm({
  onClose,
  policy,
  onPolicyUpdated,
}: {
  onClose: () => void;
  policy: DefensePolicy;
  onPolicyUpdated: (updated: DefensePolicy) => void;
}) {
  const id = useId();
  const networkPolicy = isNetworkEventType(policy.event_type);
  const [actionType, setActionType] = useState(() => resolveInitialAction(policy));
  const [cooldownSeconds, setCooldownSeconds] = useState(policy.cooldown_seconds);
  const [blockDurationMinutes, setBlockDurationMinutes] = useState(() => {
    const rawMins = Math.floor(policy.block_duration_seconds / 60);
    return rawMins >= 1 && rawMins <= 1440 ? rawMins : 30;
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const needsBlockDuration = actionType === "BLOCK_IP_NFTABLES";
  const blockDurationOptions = Array.from(
    new Set([5, 10, 15, 30, 60, 360, 1440, blockDurationMinutes]),
  ).sort((a, b) => a - b);
  const cooldownOptions = Array.from(
    new Set([30, 60, 120, 300, 600, cooldownSeconds]),
  ).sort((a, b) => a - b);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);

    const boundedDurationSeconds = needsBlockDuration
      ? Math.max(60, Math.min(86400, blockDurationMinutes * 60))
      : 0;
    const nextTargetParams: Record<string, unknown> = {
      ...(policy.target_params ?? {}),
    };
    delete nextTargetParams.service_name;
    delete nextTargetParams.target;

    const updatePayload = {
      name: policy.name,
      action_type: actionType,
      target_params: nextTargetParams,
      cooldown_seconds: cooldownSeconds,
      block_duration_seconds: boundedDurationSeconds,
      is_auto_execute: true,
    };

    try {
      const res = await updatePolicy(policy.id, updatePayload);
      onPolicyUpdated(res);
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Lỗi cập nhật chính sách");
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal onClose={onClose} labelledBy={`${id}-title`} className="policy-edit-modal">
      <div className="modal-header">
        <div>
          <span className="modal-eyebrow">
            <Sliders size={15} style={{ color: "var(--brand-indigo)" }} /> Cấu hình phản ứng tự động
          </span>
          <h2 id={`${id}-title`}>{policy.name}</h2>
        </div>
        <button
          className="icon-button"
          aria-label="Đóng biểu mẫu chỉnh sửa"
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
            <label>Sự kiện kích hoạt</label>
            <div style={{ padding: "8px 12px", background: "var(--bg-subtle)", borderRadius: "var(--radius-xs)" }}>
              <code className="font-mono text-muted" style={{ fontSize: 13 }}>{policy.event_type}</code>
            </div>
          </div>

          <div className="form-group">
            <label htmlFor={`${id}-action`}>Hành động</label>
            <select id={`${id}-action`} value={actionType} onChange={(e) => setActionType(e.target.value)} disabled={loading}>
              <option value="ALERT_ONLY">Chỉ ghi nhận cảnh báo</option>
              {networkPolicy && <option value="BLOCK_IP_NFTABLES">Chặn IP bằng nftables</option>}
            </select>
            <small className="field-hint">
              {networkPolicy
                ? "Lệnh chặn đi qua kiểm tra an toàn của Controller và Agent."
                : "Tài nguyên chỉ cảnh báo. Restart dịch vụ và xóa cache chưa được hỗ trợ trong cấu hình quyền service hiện tại."}
            </small>
          </div>

          {needsBlockDuration && (
            <div className="form-group">
              <label htmlFor={`${id}-duration`}>Thời gian chặn IP</label>
              <select
                id={`${id}-duration`}
                value={blockDurationMinutes}
                onChange={(e) => setBlockDurationMinutes(Number(e.target.value))}
                disabled={loading}
              >
                {blockDurationOptions.map((mins) => (
                  <option key={mins} value={mins}>
                    {mins >= 60 && mins % 60 === 0
                      ? mins === 1440
                        ? "24 giờ (tối đa)"
                        : `${mins / 60} giờ`
                      : `${mins} phút`}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="form-group">
            <label htmlFor={`${id}-cooldown`}>Thời gian nghỉ</label>
            <select
              id={`${id}-cooldown`}
              value={cooldownSeconds}
              onChange={(e) => setCooldownSeconds(Number(e.target.value))}
              disabled={loading}
            >
              {cooldownOptions.map((sec) => (
                <option key={sec} value={sec}>
                  {sec >= 60 && sec % 60 === 0
                    ? `${sec / 60} phút`
                    : `${sec} giây`}
                </option>
              ))}
            </select>
            <small className="field-hint">
              Khoảng thời gian nghỉ tối thiểu trước khi cho phép kích hoạt lại để tránh lặp lệnh dồn dập.
            </small>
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
          <button type="submit" className="btn btn-primary" disabled={loading}>
            <Check size={16} />
            {loading ? "Đang lưu..." : "Lưu thay đổi"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
