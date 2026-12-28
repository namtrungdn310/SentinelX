import { useEffect, useId, useState } from "react";
import { Check, Copy, Terminal } from "lucide-react";
import type { AgentBundleInfo } from "../types";
import { agentSetupError, buildLinuxBundleCommand } from "../agentInstall";

interface Props {
  nodeId: string;
  token: string;
  controllerUrl: string;
  bundleInfo: AgentBundleInfo | null;
  bundleLoading?: boolean;
  expiresAt?: string;
}

export function AgentInstallSection({
  nodeId, token, controllerUrl, bundleInfo, bundleLoading, expiresAt,
}: Props) {
  const id = useId();
  const [enableCapture, setCapture] = useState(true);
  const [enableDefense, setDefense] = useState(true);
  const [networkInterface, setInterface] = useState("");
  const [feedback, setFeedback] = useState<"copied" | "manual" | null>(null);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!expiresAt) return;
    const timer = window.setInterval(() => setNow(Date.now()), 10000);
    return () => window.clearInterval(timer);
  }, [expiresAt]);
  if (bundleLoading) return <p>Đang kiểm tra gói Agent…</p>;
  const problem = agentSetupError(controllerUrl, bundleInfo);
  if (problem) return <p role="alert" className="form-error">{problem}</p>;
  if (expiresAt && Date.parse(expiresAt) <= now) {
    return <p role="alert" className="form-error">Lệnh đã hết hạn. Mở chi tiết máy chủ để tạo lệnh mới.</p>;
  }
  const invalid = enableCapture && !!networkInterface.trim() && !/^[a-zA-Z0-9_.:-]{1,15}$/.test(networkInterface.trim());
  const command = buildLinuxBundleCommand({
    nodeId, controllerUrl, token, bundleInfo, options: { enableCapture, enableDefense, networkInterface },
  });
  const copy = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(command);
      } else {
        const field = document.createElement("textarea");
        field.value = command;
        field.style.cssText = "position:fixed;opacity:0;top:0;left:0";
        const button = document.activeElement;
        document.body.appendChild(field);
        try {
          field.select();
          if (!document.execCommand("copy")) throw new Error();
        } finally {
          field.remove();
          if (button instanceof HTMLElement) button.focus();
        }
      }
      setFeedback("copied");
    } catch {
      setFeedback("manual");
    }
  };
  return (
    <div className="sx-install">
      <div className="sx-enroll-note">
        <strong><Terminal size={16} /> Linux · systemd</strong>
        <p>Dán lệnh vào terminal trên máy mới và nhập mật khẩu sudo khi được hỏi. Cần có Python 3, uv và curl.</p>
        <p>Controller <code>{controllerUrl}</code></p>
        {(enableCapture || enableDefense) && <p>Gói cần thêm · {[enableCapture && "libpcap", enableDefense && "nftables"].filter(Boolean).join(", ")}</p>}
        <details>
          <summary>Tùy chọn giám sát và bảo vệ</summary>
          <label><input type="checkbox" checked={enableCapture} onChange={e => { setCapture(e.target.checked); setFeedback(null); }} /> Giám sát mạng (cần libpcap)</label>
          {enableCapture && <label htmlFor={id}>Giao diện mạng
            <input id={id} className="form-input" value={networkInterface} placeholder="Tự động" aria-invalid={invalid}
              onChange={e => { setInterface(e.target.value); setFeedback(null); }} />
          </label>}
          {invalid && <span role="alert" className="form-error">Tên giao diện mạng không hợp lệ.</span>}
          <label><input type="checkbox" checked={enableDefense} onChange={e => { setDefense(e.target.checked); setFeedback(null); }} /> Bật tường lửa (cần nftables)</label>
        </details>
      </div>
      <p>Lệnh chứa mã đăng ký riêng, dùng một lần {expiresAt ? `trước ${new Date(expiresAt).toLocaleString("vi-VN")}` : "trong 1 giờ"}. Chỉ dán trên máy cần thêm.</p>
      <button className="btn btn-primary" disabled={invalid} type="button" onClick={copy}>
        {feedback === "copied" ? <><Check size={16} /> Đã sao chép lệnh</> : <><Copy size={16} /> Sao chép lệnh cài đặt</>}
      </button>
      {feedback === "manual" && !invalid && (
        <label>Trình duyệt chặn sao chép. Chọn lệnh bên dưới và nhấn Ctrl+C.
          <textarea readOnly rows={4} className="form-input font-mono" value={command} onFocus={e => e.target.select()} />
        </label>
      )}
    </div>
  );
}
