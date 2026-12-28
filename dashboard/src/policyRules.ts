import type { DefensePolicy } from "./types";

const conditions: Record<string,string> = {
  cpu_threshold_detector:"CPU ≥ 80% trong 3 mẫu liên tiếp · Khẩn cấp từ 95%",
  memory_exhaustion_detector:"RAM máy hoặc dịch vụ ≥ 85% trong 3 mẫu liên tiếp · Khẩn cấp từ 95%",
  disk_saturation_detector:"Ổ đĩa ≥ 85% trong 1 mẫu · Khẩn cấp từ 95%",
  syn_flood_detector:"SYN ≥ 50 mỗi 10 giây và tỷ lệ SYN/ACK ≥ 3 hoặc không có ACK. Độ nhạy cao dùng 30 và 2,5. Tiết kiệm dùng 80 và 4.",
  port_scan_detector:"Từ 15 cổng đích mỗi 10 giây. Độ nhạy cao dùng 10, tiết kiệm dùng 25. Danh sách cổng bị cắt cũng tạo cảnh báo.",
  traffic_spike_detector:"Mỗi 10 giây có từ 300 gói UDP, 1.000 gói bất kỳ hoặc 5 MB lưu lượng.",
};
export const recoveryRules: Partial<Record<string, { action: string, label: string, hint: string }>> = {
  cpu_threshold_detector: {
    action: "RESTART_WORKLOAD",
    label: "Khởi động lại dịch vụ",
    hint: "Chỉ khởi động lại khi dịch vụ chiếm phần lớn CPU và đang xuất báo cáo. Báo cáo đang chạy sẽ bị hủy.",
  },
  memory_exhaustion_detector: {
    action: "CLEAR_APP_CACHE",
    label: "Dọn bộ nhớ đệm danh mục",
    hint: "Chỉ dọn danh mục khi RAM của dịch vụ vượt ngưỡng. Dịch vụ vẫn chạy và bộ nhớ đệm của Linux được giữ nguyên.",
  },
};
export const condition = (type: string) => conditions[type] ?? "Chưa có mô tả điều kiện";
export const networkRule = (type:string) => /flood|scan|traffic/.test(type);

const blockRule = { action: "BLOCK_IP_NFTABLES", label: "Chặn IP", hint: "" };

export function automaticRule(policy: DefensePolicy) {
  const rule = ["syn_flood_detector", "port_scan_detector", "traffic_spike_detector", "udp_flood_detector"].includes(policy.event_type)
    ? blockRule : recoveryRules[policy.event_type];
  if (rule && (policy.action_type === rule.action || policy.action_type === "ALERT_ONLY")) return rule;
}

export function automaticEnabled(policy: DefensePolicy) {
  return policy.is_active && policy.is_auto_execute && automaticRule(policy)?.action === policy.action_type;
}

export function toggleAutomatic(policy: DefensePolicy) {
  const rule = automaticRule(policy);
  if (!rule) throw new Error("Chính sách này chưa hỗ trợ xử lý tự động.");
  if (automaticEnabled(policy)) return { is_active: false };
  const enable = { is_active: true, is_auto_execute: true };
  if (rule.action === policy.action_type) return enable;
  // A fresh project can have an alert-only preset. Convert it only on explicit opt-in.
  return {
    ...enable,
    action_type: rule.action,
    ...(rule === blockRule
      ? { block_duration_seconds: policy.block_duration_seconds || 300 }
      : { block_duration_seconds: 0, cooldown_seconds: Math.max(30, policy.cooldown_seconds) }),
  };
}
