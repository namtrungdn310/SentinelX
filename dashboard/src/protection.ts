import type { DefenseAction, Incident, IncidentDecision, Node } from "./types";
import { activeBlocks } from "./overview";
import { nodeLabel } from "./presentation";

export const incidentStates = {
  DETECTED: "Đã phát hiện", MITIGATING: "Đang xử lý", RESOLVED: "Đã giải quyết", FALSE_POSITIVE: "Báo động giả",
};

export function decisionText(d?: IncidentDecision | null) {
  if (!d) return "Chưa có quyết định";
  switch (d.status) {
    case "DENIED_WHITELIST": return d.reason?.startsWith("Invalid") ? "Từ chối do địa chỉ hoặc cấu hình không hợp lệ" : "Không chặn · IP được bảo vệ";
    case "DENIED_COOLDOWN": return "Trong thời gian nghỉ";
    case "DENIED_DUPLICATE": return "Đã có lệnh tương ứng";
    case "DENIED_DISABLED": return "Chỉ cảnh báo · Đã tắt tự động";
    case "NO_POLICY_MATCH": return d.reason?.includes("inbound") ? "Chưa đủ bằng chứng lưu lượng vào" : "Không có chính sách phù hợp";
    case "ACTION_AUTHORIZED": return d.action_type === "ALERT_ONLY" ? "Chỉ cảnh báo" :
      d.automatic ? "Đã cho phép thực thi" : "Chờ xử lý thủ công";
    default: return "Chưa xác định";
  }
}

export function expiry(a: DefenseAction) {
  if (a.effective_until) return Date.parse(a.effective_until);
  const ttl = Number(a.command_payload?.duration_seconds);
  return ttl > 0 ? Date.parse(a.applied_at ?? a.created_at) + ttl * 1000 : NaN;
}

export function recoveryEvidence(a: DefenseAction) {
  const m = a.execution_metadata;
  if (a.status !== "APPLIED" || m?.verified !== true || m.action !== a.action_type ||
      m.executor !== "service_recovery" || typeof m.pid !== "number" || typeof m.previous_pid !== "number") return "";
  if (a.action_type === "RESTART_WORKLOAD" && m.previous_pid !== m.pid)
    return `PID ${m.previous_pid} → ${m.pid} · Dịch vụ đã phản hồi`;
  if (a.action_type === "CLEAR_APP_CACHE" && m.previous_pid === m.pid &&
      typeof m.before_bytes === "number" && typeof m.after_bytes === "number" &&
      m.before_bytes > m.after_bytes) {
    const mib = (bytes: number) => (bytes / 1048576).toLocaleString("vi-VN", { maximumFractionDigits: 1 });
    return `RAM dịch vụ ${mib(m.before_bytes)} → ${mib(m.after_bytes)} MiB · Giữ nguyên PID ${m.pid}`;
  }
  return "";
}

export function actionText(a: DefenseAction, now: number) {
  if (a.status === "APPLIED") {
    if (a.action_type === "RESTART_WORKLOAD") return "Đã khởi động lại dịch vụ";
    if (a.action_type === "CLEAR_APP_CACHE") return "Đã dọn bộ nhớ đệm danh mục";
    if (a.action_type === "UNBLOCK_IP_NFTABLES") return "Đã gỡ chặn";
    if (a.action_type === "ALERT_ONLY") return "Chỉ cảnh báo";
    if (a.action_type !== "BLOCK_IP_NFTABLES") return "Đã thực thi";
    if (!Number.isFinite(expiry(a))) return "Chưa rõ thời hạn";
    return expiry(a) <= now ? "Hết hạn · chờ xác nhận gỡ" : "Đang chặn";
  }
  if (a.action_type === "ALERT_ONLY" && a.status === "SKIPPED") return "Chỉ cảnh báo";
  return ({
    PENDING: "Chờ Agent nhận lệnh", SENT: "Chờ Agent xác nhận", FAILED: "Thực thi thất bại",
    SIMULATED: "Đã mô phỏng", SKIPPED: "Đã bỏ qua", CANCELLED: "Đã hủy", REVERTED: "Đã gỡ chặn", EXPIRED: "Quá hạn gửi lệnh",
  })[a.status] ?? "Chưa xác định";
}

export function reaction(incident: Incident, actions: DefenseAction[], now: number) {
  const linked = actions.filter(a => a.incident_id === incident.id && a.action_type !== "ALERT_ONLY");
  const pending = linked.find(a => a.status === "SENT" || a.status === "PENDING");
  if (pending) return pending.action_type === "UNBLOCK_IP_NFTABLES" ? "Đang gỡ chặn" : actionText(pending, now);
  if (activeBlocks(linked, now).length) return "Đang chặn";
  const latest = linked[0];
  const decision = incident.latest_decision;
  if (latest && decision?.status === "DENIED_COOLDOWN" &&
      ["RESTART_WORKLOAD", "CLEAR_APP_CACHE"].includes(latest.action_type)) return actionText(latest, now);
  if (latest && (!decision || Date.parse(latest.agent_ack_at ?? latest.created_at) >= Date.parse(decision.created_at))) return actionText(latest, now);
  if (incident.defense_status === "DELIVERY_FAILED") return "Lỗi gửi lệnh";
  if (incident.defense_status === "EXECUTION_FAILED") return "Thực thi thất bại";
  return decisionText(decision);
}

export function readyForFirewall(n: Node) {
  const caps = n.agent_capabilities;
  const runtime = caps?.runtime_status as { executor?: string } | undefined;
  const actions = caps?.supported_actions;
  return n.status === "online" && caps?.executor_mode === "nftables" &&
    runtime?.executor === "ready" && Array.isArray(actions) &&
    actions.includes("BLOCK_IP_NFTABLES") && actions.includes("UNBLOCK_IP_NFTABLES");
}

export function hostName(nodes: Node[], id?: string | null) {
  const node = nodes.find(n => n.id === id);
  return node ? nodeLabel(node) : "Không xác định";
}

export function stamp(value: string) {
  return new Date(value).toLocaleString("vi-VN", { hour12: false });
}
