import { Trash2, X } from "lucide-react";
import { useState } from "react";
import { removeHistory } from "../api";
import { Modal } from "./Modal";
import type { SecurityToastPayload } from "./SecurityToast";

interface Entry {
  id: string;
  title: string;
  detail: string;
}

interface Props<T> {
  kind: "incidents" | "defense";
  projectId?: string | null;
  entries: T[];
  describe: (item: T) => Omit<Entry, "id">;
  disabled: boolean;
  onReload: () => void;
  onNotify?: (toast: SecurityToastPayload) => void;
}

export function HistoryCleanup<T extends { id: string }>({
  kind, projectId, entries, describe, disabled, onReload, onNotify,
}: Props<T>) {
  const [snapshot, setSnapshot] = useState<Entry[] | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const incidents = kind === "incidents";
  const noun = incidents ? "sự cố" : "bản ghi";
  const title = incidents ? "Xóa sự cố đã giải quyết" : "Xóa lịch sử thực thi";
  const candidates = snapshot ?? [];
  const allChecked = checked.size === candidates.length;
  const available = new Set(snapshot ? entries.map(entry => entry.id) : []);
  const changed = candidates.some(entry => checked.has(entry.id) && !available.has(entry.id));
  const close = () => { if (!busy) setSnapshot(null); };

  async function submit() {
    if (!projectId || disabled || busy || changed || !checked.size || error) return;
    setBusy(true);
    try {
      await removeHistory(kind, projectId, [...checked]);
      setSnapshot(null);
      onNotify?.({
        id: `cleanup-${kind}-${Date.now()}`, type: "recovery",
        title: `Đã xóa ${checked.size} ${noun}`,
        message: incidents ? "Danh sách sự cố đã được cập nhật." : "Các quy tắc đang hiệu lực được giữ nguyên.",
      });
    } catch (err) {
      setError(err instanceof Error && err.message.startsWith("Không thể xóa")
        ? err.message : "Chưa xác nhận được kết quả. Hãy kiểm tra lại danh sách trước khi thử lại.");
    } finally {
      setBusy(false);
      onReload();
    }
  }

  return <>
    <button className="btn btn-outline cleanup-trigger"
      disabled={disabled || !projectId || !entries.length}
      aria-haspopup="dialog" onClick={() => {
        // Freeze the filtered set. New real-time arrivals must never join a selection.
        setSnapshot(entries.map(item => ({ id: item.id, ...describe(item) })));
        setChecked(new Set());
        setError("");
      }}>
      <Trash2 size={16} aria-hidden="true"/>{title}
    </button>
    {snapshot && <Modal className="cleanup-dialog" labelledBy="cleanup-title" onClose={close}>
      <div className="modal-header">
        <h2 id="cleanup-title">{title}</h2>
        <button className="icon-button" aria-label="Đóng" disabled={busy} onClick={close}>
          <X size={18} aria-hidden="true"/>
        </button>
      </div>
      <div className="modal-body">
        <p>{incidents
          ? "Chỉ liệt kê sự cố đã giải quyết khớp với bộ lọc trên tất cả các trang. Sự cố đã xóa không thể khôi phục."
          : "Chỉ liệt kê lệnh đã kết thúc khớp với bộ lọc trên tất cả các trang. Chi tiết sự cố vẫn giữ kết quả xử lý."}</p>
        <div className="cleanup-list">
          <label className="cleanup-all">
            <input type="checkbox" data-autofocus disabled={busy || !!error} checked={allChecked}
              ref={el => { if (el) el.indeterminate = checked.size > 0 && !allChecked; }}
              onChange={e => setChecked(new Set(e.target.checked ? candidates.map(item => item.id) : []))}/>
            Chọn tất cả ({candidates.length})
          </label>
          {candidates.map(item => <label key={item.id}>
            <input type="checkbox" disabled={busy || !!error} checked={checked.has(item.id)}
              onChange={e => {
                const next = new Set(checked);
                if (e.target.checked) next.add(item.id);
                else next.delete(item.id);
                setChecked(next);
              }}/>
            <span>{item.title}<small>{item.detail}</small></span>
          </label>)}
        </div>
      </div>
      <div className="modal-actions">
        {!busy && (error || changed || disabled || checked.size > 1000) &&
          <p role="alert">{error || (checked.size > 1000 ? "Chọn tối đa 1.000 mục mỗi lần."
            : "Danh sách đã thay đổi hoặc mất đồng bộ. Hãy đóng và kiểm tra lại.")}</p>}
        <button className="btn btn-outline" disabled={busy} onClick={close}>Hủy</button>
        <button className="btn btn-danger" onClick={() => void submit()}
          disabled={busy || !checked.size || checked.size > 1000 || !!error || disabled || changed}>
          <Trash2 size={16} aria-hidden="true"/>
          {busy ? "Đang xóa…" : checked.size ? `Xóa ${checked.size} ${noun}` : "Xóa đã chọn"}
        </button>
      </div>
    </Modal>}
  </>;
}
