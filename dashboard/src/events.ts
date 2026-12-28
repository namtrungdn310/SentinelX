import type { Node, RealtimeMessage } from "./types";
import { nodeAddresses, severityLabel } from "./presentation";

export const categories = {
  all: "Tất cả", status: "Kết nối", resource: "Tài nguyên",
  security: "Mạng", defense: "Bảo vệ", admin: "Quản trị",
} as const;
export type EventCategory = keyof typeof categories;

const eventLabels: Record<string, string> = {
  admin_action: "Thao tác quản trị",
  node_status: "Kết nối máy chủ",
  heartbeat: "Tín hiệu hoạt động",
  system_alert: "Cảnh báo hệ thống",
  detection_alert: "Bất thường tài nguyên",
  node_enrolled: "Đăng ký máy chủ",
  incident_alert: "Phát hiện sự cố an ninh",
  incident_update: "Cập nhật sự cố an ninh",
  defense_action_created: "Tạo lệnh bảo vệ",
  defense_action_updated: "Cập nhật lệnh bảo vệ",
  defense_action_reverted: "Gỡ bỏ khóa IP",
  recovery_completed: "Khôi phục hoàn tất",
};

const defenseEvents = new Set([
  "defense_action_created",
  "defense_action_updated",
  "defense_action_reverted",
  "recovery_completed",
]);

const statusEvents = new Set([
  "node_status",
  "node_enrolled",
]);

export function eventLabel(event: string): string {
  return Object.hasOwn(eventLabels, event) ? eventLabels[event] : "Sự kiện khác";
}

function detectionMessage(event: RealtimeMessage): string {
  const details = event.data.details;
  const severity = severityLabel(String(event.data.severity), "Cảnh báo");
  if (!details || typeof details !== "object" || Array.isArray(details)) return severity;
  const value = details as Record<string, unknown>;

  // Network attack detection events (M4: SYN_FLOOD, PORT_SCAN, UDP_FLOOD, TRAFFIC_SPIKE)
  const attackType = typeof value.attack_type === "string" ? value.attack_type.toUpperCase() : "";
  const sourceIp =
    (typeof value.source_ip === "string" && value.source_ip) ||
    (typeof event.data.attacker_ip === "string" && event.data.attacker_ip) ||
    "";
  if (attackType || sourceIp) {
    const attackLabels: Record<string, string> = {
      SYN_FLOOD: "SYN Flood",
      PORT_SCAN: "Dò quét cổng",
      UDP_FLOOD: "UDP Flood",
      TRAFFIC_SPIKE: "Đột biến lưu lượng",
    };
    const label = attackLabels[attackType] ?? "Bất thường mạng";
    const extra =
      value.extra_context && typeof value.extra_context === "object"
        ? (value.extra_context as Record<string, unknown>)
        : undefined;
    const ipPart = sourceIp ? ` · IP ${sourceIp}` : "";
    if (attackType === "PORT_SCAN") {
      const portCount =
        typeof extra?.ports_scanned_count === "number"
          ? extra.ports_scanned_count
          : Array.isArray(value.targeted_ports)
            ? value.targeted_ports.length
            : null;
      const portPart = portCount !== null ? ` · ${portCount} cổng` : "";
      return `${severity} · ${label}${ipPart}${portPart}`;
    }
    if (attackType === "SYN_FLOOD" && typeof value.syn_count === "number") {
      return `${severity} · ${label}${ipPart} · ${value.syn_count} SYN`;
    }
    if (typeof value.packet_count === "number") {
      return `${severity} · ${label}${ipPart} · ${value.packet_count} pkt`;
    }
    return `${severity} · ${label}${ipPart}`;
  }

  const names: Record<string, string> = {
    cpu_percent: "CPU",
    memory_percent: "RAM máy",
    service_memory_percent: "RAM dịch vụ",
    disk_percent: "Ổ đĩa",
  };
  const rawMetric = String(value.metric_name);
  const metric = Object.hasOwn(names, rawMetric) ? names[rawMetric] : "Tài nguyên";
  const current = value.current_value;
  const threshold = value.threshold_value;
  if (typeof current !== "number" || typeof threshold !== "number") return `${severity} · ${metric}`;
  const count = typeof value.consecutive_samples === "number" ? value.consecutive_samples : 1;
  return `${severity} · ${metric} ${current}% ≥ ${threshold}% · ${count} mẫu liên tiếp`;
}

// A node_status packet can carry capability updates while connectivity is unchanged.
// Keep updating the node itself, but only log a change from a known previous state.
export function connectionChange(before: Node, after: Node, timestamp: string): RealtimeMessage | null {
  if (before.status === after.status || before.id !== after.id) return null;
  return {
    event: "node_status", timestamp,
    data: {
      node_id: after.id, project_id: after.project_id, hostname: after.hostname,
      previous_status: before.status, status: after.status,
    },
  };
}

// Controller timestamps order the connectivity signals, independently of the
// agent clock used by sample.observed_at. A replay must not reverse a newer loss.
export function signalTime(message: RealtimeMessage) {
  const { event, data } = message;
  if (event === "metric_update" && data.samples?.length) {
    return Date.parse(data.received_at ?? message.timestamp);
  }
  if (event === "node_status" && ["online", "offline", "unenrolled"].includes(String(data.status))) {
    return Date.parse(message.timestamp);
  }
  return NaN;
}

export function isNotableEvent(message: RealtimeMessage) {
  const { event, data } = message;
  if (event === "node_status") {
    return Boolean(data.previous_status && data.status && data.status !== data.previous_status);
  }
  return defenseEvents.has(event) || event === "admin_action" || event === "node_enrolled" || event === "incident_alert" ||
    (event === "system_alert" && Boolean(data.message || data.title || data.summary)) ||
    (event === "incident_update" && (data.status === "RESOLVED" || data.status === "FALSE_POSITIVE"));
}

export function eventTitle(message: RealtimeMessage) {
  if (message.event === "detection_alert") {
    const details = message.data.details as Record<string, unknown> | undefined;
    if (details?.attack_type || details?.source_ip || message.data.attacker_ip) return "Bất thường mạng";
  }
  return eventLabel(message.event);
}

export function formatRealtimeMessage(event: RealtimeMessage): string {
  if (event.event === "node_status") {
    const { status, previous_status: before } = event.data;
    if (status === "online") {
      if (before === "offline") return "Đã kết nối lại";
      if (before === "unenrolled") return "Đã đăng ký và kết nối";
      return "Máy chủ đang trực tuyến";
    }
    if (status === "offline") return before === "online" ? "Mất kết nối với máy chủ" : "Máy chủ ngoại tuyến";
    if (status === "unenrolled") return "Máy chủ đang chờ đăng ký";
    return String(event.data.message ?? "Chưa xác định được trạng thái kết nối");
  }
  if (event.event === "heartbeat") return "Agent gửi tín hiệu hoạt động";
  if (event.event === "node_enrolled") return "Máy chủ đã đăng ký";
  if (event.event === "detection_alert") return detectionMessage(event);
  if (event.event === "incident_alert") {
    const summary = event.data.title || event.data.summary;
    if (summary) {
      const cleanSummary = String(summary).trim().replace(/\s*\n+\s*/g, " · ");
      if (event.data.attacker_ip && !cleanSummary.includes(String(event.data.attacker_ip))) {
        return `${cleanSummary} · IP: ${event.data.attacker_ip}`;
      }
      return cleanSummary;
    }
    const attacker = event.data.attacker_ip ? ` · IP: ${event.data.attacker_ip}` : "";
    return `Phát hiện sự cố an ninh${attacker}`;
  }
  if (event.event === "incident_update") {
    const statusLabels: Record<string, string> = {
      DETECTED: "Đã phát hiện",
      MITIGATING: "Đang xử lý",
      RESOLVED: "Đã giải quyết",
      FALSE_POSITIVE: "Báo động giả",
    };
    const defenseLabels: Record<string, string> = {
      DELIVERY_FAILED: "Tải lệnh bị lỗi",
      EXECUTION_FAILED: "Kích hoạt bị lỗi",
    };
    const defLabel =
      typeof event.data.defense_status === "string"
        ? defenseLabels[event.data.defense_status]
        : undefined;
    const rawStatus = typeof event.data.status === "string" ? event.data.status : "";
    const readable = defLabel ?? statusLabels[rawStatus] ?? rawStatus;
    const title = String(event.data.title || "Sự cố");
    return readable ? title + " · " + readable : title;
  }
  if (isAlertOnly(event)) return "Ghi nhận cảnh báo theo chính sách";
  if (event.event === "defense_action_created") {
    if (event.data.status === "SKIPPED") return "Đã bỏ qua lệnh bảo vệ";
    const actionType = String(event.data.action_type ?? "BLOCK_IP_NFTABLES");
    const cmdPayload =
      event.data.command_payload && typeof event.data.command_payload === "object"
        ? (event.data.command_payload as Record<string, unknown>)
        : undefined;
    if (actionType === "UNBLOCK_IP_NFTABLES") {
      const target = event.data.target_ip ? `địa chỉ IP ${event.data.target_ip}` : "mục tiêu";
      return `Xếp hàng gỡ chặn ${target}`;
    }
    if (actionType === "RESTART_WORKLOAD") return "Xếp hàng khởi động lại dịch vụ";
    if (actionType === "CLEAR_APP_CACHE") return "Xếp hàng dọn bộ nhớ đệm danh mục";
    if (actionType === "RESTART_SERVICE") {
      const svc = String(cmdPayload?.service_name ?? cmdPayload?.target ?? "dịch vụ");
      return `Xếp hàng khởi động lại ${svc}`;
    }
    if (actionType === "CLEAR_OS_CACHE") {
      return "Xếp hàng giải phóng bộ nhớ đệm hệ điều hành";
    }
    const target = event.data.target_ip ? `địa chỉ IP ${event.data.target_ip}` : "mục tiêu";
    const seconds = Number(event.data.duration_seconds ?? cmdPayload?.duration_seconds);
    const duration = Number.isFinite(seconds) && seconds > 0
      ? " trong " + (seconds % 60 === 0 ? seconds / 60 + " phút" : seconds + " giây") : "";
    return `${event.data.status === "APPLIED" ? "Đã chặn" : "Xếp hàng chặn"} ${target}${duration}`;
  }
  if (event.event === "defense_action_updated") {
    const actionType = String(event.data.action_type ?? "");
    const status = String(event.data.status ?? "");
    const target = event.data.target_ip ? `IP ${event.data.target_ip}` : "IP";
    const task = actionType === "RESTART_WORKLOAD" ? "khởi động lại dịch vụ" :
      actionType === "CLEAR_APP_CACHE" ? "dọn bộ nhớ đệm danh mục" :
      actionType === "RESTART_SERVICE" ? "khởi động lại dịch vụ" :
      actionType === "CLEAR_OS_CACHE" ? "giải phóng bộ nhớ đệm" :
      actionType === "UNBLOCK_IP_NFTABLES" ? "gỡ chặn " + target :
      actionType === "BLOCK_IP_NFTABLES" ? "chặn " + target : "bảo vệ";
    switch (status) {
      case "APPLIED": return "Đã " + task;
      case "FAILED": return "Không thể " + task;
      case "SENT": return "Đã gửi lệnh " + task + " tới Agent";
      case "PENDING": return "Đang chờ Agent nhận lệnh " + task;
      case "CANCELLED": return "Đã hủy lệnh " + task;
      case "SIMULATED": return "Đã mô phỏng " + task;
      case "SKIPPED": return "Đã bỏ qua lệnh " + task;
      case "EXPIRED": return "Lệnh " + task + " đã hết hạn";
      case "REVERTED": return "Đã hoàn tác lệnh " + task;
      default: return "Lệnh " + task + " chưa có kết quả";
    }
  }
  if (event.event === "defense_action_reverted") {
    const target = event.data.target_ip ? `địa chỉ IP ${event.data.target_ip}` : "mục tiêu";
    return `Đã gỡ chặn ${target}`;
  }
  if (event.event === "recovery_completed") {
    return "Đã hoàn tất khôi phục";
  }
  return String(event.data.message || event.data.title || event.data.summary || "Không có mô tả");
}

function isAlertOnly(event: RealtimeMessage) {
  return (event.event === "defense_action_created" || event.event === "defense_action_updated") &&
    event.data.action_type === "ALERT_ONLY" && (!event.data.status || event.data.status === "SKIPPED");
}

export function isJournalEvent({ event, data }: RealtimeMessage) {
  if (["metric_update", "network_feature_update", "heartbeat", "ping", "pong",
    "dashboard_changed", "node_renamed"].includes(event)) return false;
  if (event === "incident_update" && data.event_count !== undefined) return false;
  return event !== "node_status" || !!(data.status && data.previous_status && data.status !== data.previous_status);
}

export function journalKey(item: RealtimeMessage) {
  const { event, data, timestamp } = item;
  if (data.id && isAlertOnly(item)) return `alert_only:${data.id}`;
  if (data.id && (event === "detection_alert" || event === "admin_action" || event === "incident_alert")) {
    return `${event}:${data.id}`;
  }
  return [event, data.id, data.node_id, data.status, data.defense_status, timestamp].join("/");
}

/** Stable IDs unite REST history and WebSocket replay without duplicate alerts. */
export function journalEvents(...sources: RealtimeMessage[][]): RealtimeMessage[] {
  const items = new Map<string, RealtimeMessage>();
  for (const event of sources.flat()) {
    if (!isJournalEvent(event)) continue;
    const key = journalKey(event);
    const existing = items.get(key);
    if (!existing || (event.data.record_id && !existing.data.record_id) ||
      (!existing.data.record_id && Date.parse(event.timestamp) > Date.parse(existing.timestamp))) {
      items.set(key, event);
    }
  }
  return [...items.values()].sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
}

// A metric can reveal a reconnect just before the Controller records its heartbeat.
// Keep the newer event for each run of identical connection states per node.
export function recentActivity(...sources: RealtimeMessage[][]): RealtimeMessage[] {
  const states = new Map<string, unknown>();
  return journalEvents(...sources).filter(event => {
    if (!isNotableEvent(event)) return false;
    const { node_id, status } = event.data;
    if (event.event !== "node_status" || !node_id) return true;
    if (states.get(node_id) === status) return false;
    states.set(node_id, status);
    return true;
  });
}

export function mergeEvents(...sources: RealtimeMessage[][]): RealtimeMessage[] {
  return journalEvents(...sources).slice(0, 50);
}

export function eventCategory(item: RealtimeMessage): Exclude<EventCategory, "all"> {
  const { event, data } = item;
  if (event === "admin_action") return "admin";
  if (statusEvents.has(event)) return "status";
  if (defenseEvents.has(event)) return "defense";
  if (event === "detection_alert") return eventTitle(item) === "Bất thường mạng" ? "security" : "resource";
  if (event === "system_alert" || /\b(cpu|ram|memory|disk)\b|ổ đĩa|bộ nhớ/i.test(String(data.title ?? ""))) return "resource";
  return "security";
}

export const tones = { info: "Thông tin", warn: "Cảnh báo", crit: "Nguy hiểm", ok: "Thành công" };
export function eventTone(item: RealtimeMessage): keyof typeof tones {
  const {event, data} = item;
  const state = String(data.status);
  if (event === "node_status") return state === "offline" ? "warn" : state === "online" ? "ok" : "info";
  if (state === "FAILED" || data.defense_status === "EXECUTION_FAILED" || data.defense_status === "DELIVERY_FAILED") return "crit";
  if (["APPLIED", "RESOLVED", "REVERTED"].includes(state) ||
      event === "defense_action_reverted" || event === "recovery_completed" || event === "node_enrolled") return "ok";
  if (state === "FALSE_POSITIVE" || isAlertOnly(item)) return "info";
  if (state === "EXPIRED" || state === "SKIPPED") return "warn";
  if (["detection_alert","system_alert","incident_alert"].includes(event)) {
    return data.severity === "CRITICAL" ? "crit" : "warn";
  }
  return "info";
}

export function eventToneLabel(item: RealtimeMessage) {
  const label = tones[eventTone(item)];
  if (item.event === "incident_alert" || item.event === "detection_alert") {
    return severityLabel(String(item.data.severity), label);
  }
  return label;
}

export function journalDescription(item: RealtimeMessage) {
  if (item.event === "incident_alert" && item.data.title) return "Phát hiện sự cố · " + formatRealtimeMessage(item);
  if (item.event === "detection_alert") return detectionMessage(item).replace(/^[^·]+ · /, "");
  if (item.event === "node_status" && item.data.status === "offline") return "Mất kết nối với máy chủ";
  return formatRealtimeMessage(item);
}

export function filterEvents(
  events: RealtimeMessage[], nodes: Node[], category: EventCategory, query: string,
): RealtimeMessage[] {
  const normalized = query.trim().toLocaleLowerCase("vi-VN");
  const hosts = new Map(nodes.map(node => [node.id, [
    node.hostname, node.display_name, node.ip_address, node.lb_backend_ip, ...nodeAddresses(node),
  ].join(" ")]));
  return events.filter(item => {
    if (!isJournalEvent(item) || (category !== "all" && eventCategory(item) !== category)) return false;
    if (!normalized) return true;
    const { data } = item;
    return [item.event, eventTitle(item), journalDescription(item), categories[eventCategory(item)],
      eventToneLabel(item), hosts.get(data.node_id ?? "") ?? data.hostname ?? "Controller",
      data.id, data.incident_id, data.attacker_ip, data.target_ip, data.detector_name,
      (data.details as Record<string, unknown> | undefined)?.metric_name,
    ].some(value => String(value ?? "").toLocaleLowerCase("vi-VN").includes(normalized));
  });
}
