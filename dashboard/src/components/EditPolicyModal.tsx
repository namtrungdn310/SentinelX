import { formatPolicyDuration } from "../presentation";
import { condition, networkRule, recoveryRules } from "../policyRules";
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
  const recovering = !!recoveryRules[policy.event_type];
  const [cooldownSeconds, setCooldownSeconds] = useState(
    recovering ? Math.max(30, policy.cooldown_seconds) : policy.cooldown_seconds,
  );
  const [duration,setDuration] = useState(policy.block_duration_seconds || 300);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const needsBlockDuration = networkRule(policy.event_type);
  const blockDurationOptions = Array.from(
    new Set([300,600,900,1800,3600,21600,86400,duration]),
  ).sort((a, b) => a - b);
  const cooldownOptions = Array.from(
    new Set([30, 60, 120, 300, 600, cooldownSeconds]),
  ).sort((a, b) => a - b);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);

    const updatePayload = {
      ...(cooldownSeconds !== policy.cooldown_seconds && { cooldown_seconds: cooldownSeconds }),
      ...(needsBlockDuration && duration !== policy.block_duration_seconds &&
        { block_duration_seconds: duration }),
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
              {condition(policy.event_type)}
            </div>
          </div>

          {needsBlockDuration && (
            <div className="form-group">
              <label htmlFor={`${id}-duration`}>Thời gian chặn IP</label>
              <select
                id={`${id}-duration`}
                value={duration}
                onChange={(e) => setDuration(Number(e.target.value))}
                disabled={loading}
              >
                {blockDurationOptions.map(seconds => (
                  <option key={seconds} value={seconds}>{formatPolicyDuration(seconds)}</option>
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
              Thời gian tối thiểu giữa hai lần xử lý cùng một sự cố trên một máy chủ.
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
