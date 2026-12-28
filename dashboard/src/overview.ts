import { CPU_WARNING, RAM_WARNING, formatBytes, formatPercent, healthLabels, nodeHealth, nodeLabel, validMetric } from "./presentation";
import type { DefenseAction, Incident, MetricSample, Node } from "./types";

export type Histories = Record<string, MetricSample[]>;
export const DISK_WARNING = 85;
export const resourceLabels = { ...healthLabels, recovering: "Đang theo dõi" };
export type ResourceHealth = keyof typeof resourceLabels;
export type ResourceStatus = { health: ResourceHealth; label: string; detail?: string };
// Presets report every 2, 5 or 10 seconds. Never stretch a delta over a long outage.
export const staleMs = 30_000;
export function networkRate(samples: MetricSample[], index: number, direction: "rx" | "tx") {
  const sample = samples[index];
  const previous = samples[index - 1];
  if (!previous || !sample) return null;
  const ms = Date.parse(sample.observed_at) - Date.parse(previous.observed_at);
  const bytes = sample[direction === "rx" ? "network_rx_bytes" : "network_tx_bytes"];
  return validMetric(bytes) && ms > 0 && ms <= 15_000 ? bytes * 1000 / ms : null;
}

export function formatRate(value: number | null) {
  return value === null ? "—" : formatBytes(value) + "/s";
}

export function activeBlocks(actions: DefenseAction[], now: number) {
  return actions.filter(a => {
    if (!a.target_ip || a.action_type !== "BLOCK_IP_NFTABLES" || a.status !== "APPLIED") return false;
    const ttl = Number(a.command_payload?.duration_seconds);
    if (a.effective_until) return Date.parse(a.effective_until) > now;
    return ttl > 0 && Date.parse(a.applied_at ?? a.created_at) + ttl * 1000 > now;
  });
}

// A heartbeat alone cannot make an old reading current again. Compare sample
// timestamps from the same Agent, not its clock against Controller receipt time.
export function trackOfflineSample(previous: Node | undefined, next: Node, samples?: MetricSample[]): Node {
  const time = Date.parse(samples?.at(-1)?.observed_at ?? "");
  const boundary = previous?.offlineSampleAt;
  if (next.status !== "online" && Number.isFinite(time)) {
    return { ...next, offlineSampleAt: Math.max(boundary ?? time, time) };
  }
  return { ...next, offlineSampleAt: boundary };
}

export function sampleState(node: Node, histories: Histories, now: number) {
  const time = Date.parse(histories[node.id]?.at(-1)?.observed_at ?? "");
  const waiting = node.offlineSampleAt !== undefined && !(time > node.offlineSampleAt);
  const expired = Number.isFinite(time) && now - time > staleMs;
  return { time, stale: node.status === "online" && (waiting || expired) };
}

export function currentResources(node: Node, histories: Histories, now: number): Node {
  if (node.status === "online" && !sampleState(node, histories, now).stale) return node;
  return {
    ...node, latestCpu: undefined, latestMemory: undefined, latestDisk: undefined,
    latestRxBytes: undefined, latestTxBytes: undefined,
  };
}

// Only a confirmed action on this incident can put a healthy reading in recovery.
// The Controller closes the incident after observing a quiet period.
export function resourceStatuses(
  nodes: Node[], histories: Histories, now: number, incidents: Incident[], actions: DefenseAction[],
) {
  const latest = new Map<string, DefenseAction>();
  for (const action of actions) {
    if (!action.incident_id || !["RESTART_WORKLOAD", "CLEAR_APP_CACHE"].includes(action.action_type)) continue;
    const previous = latest.get(action.incident_id);
    if (!previous || Date.parse(action.created_at) > Date.parse(previous.created_at)) {
      latest.set(action.incident_id, action);
    }
  }
  const open = new Map<string, ResourceStatus>();
  for (const incident of incidents) {
    const id = incident.node_id;
    if (!id || incident.attacker_ip || !["DETECTED", "MITIGATING"].includes(incident.status)) continue;
    const action = latest.get(incident.id);
    const decision = incident.latest_decision;
    const newerCommand = decision?.status === "ACTION_AUTHORIZED" &&
      Date.parse(decision.created_at) > Date.parse(action?.agent_ack_at ?? action?.created_at ?? "");
    const applied = !newerCommand && !incident.defense_status && action?.node_id === id && action.status === "APPLIED";
    if (!applied) {
      open.set(id, { health: "warn", label: "Cảnh báo", detail: incident.title });
    } else if (!open.has(id)) {
      open.set(id, {
        health: "recovering", label: resourceLabels.recovering,
        detail: "Đã thực thi lệnh. Đang theo dõi để xác nhận máy chủ ổn định.",
      });
    }
  }
  const statuses = new Map<string, ResourceStatus>();
  for (const node of nodes) {
    const health = nodeHealth(node);
    let status: ResourceStatus = { health, label: resourceLabels[health] };
    if (sampleState(node, histories, now).stale) {
      status = { health: "unknown", label: "Mẫu đã cũ" };
    } else if (node.status === "online") {
      const service = histories[node.id]?.at(-1)?.service_memory;
      const cpu = validMetric(node.latestCpu) && node.latestCpu >= CPU_WARNING;
      const ram = validMetric(node.latestMemory) && node.latestMemory >= RAM_WARNING;
      if (service && validMetric(service.current_bytes) && validMetric(service.high_bytes) &&
          service.high_bytes > 0 && service.current_bytes * 100 >= RAM_WARNING * service.high_bytes) {
        status = {
          health: "warn", label: "RAM dịch vụ cao",
          detail: service.unit + " dùng " + formatPercent(Math.min(100, service.current_bytes * 100 / service.high_bytes)) + " hạn mức RAM",
        };
      } else if (cpu || ram) {
        status = { health: "warn", label: cpu && ram ? "CPU và RAM cao" : cpu ? "CPU cao" : "RAM cao" };
      } else if (validMetric(node.latestDisk) && node.latestDisk >= DISK_WARNING) {
        status = { health: "warn", label: "Ổ đĩa gần đầy" };
      } else if (health === "ok") {
        status = open.get(node.id) ?? status;
      }
    }
    statuses.set(node.id, status);
  }
  return statuses;
}

export type HostSortKey = "name" | "cpu" | "memory" | "disk";
export type HostSort = { key: HostSortKey; ascending: boolean } | null;

export function nextHostSort(sort: HostSort, key: HostSortKey) {
  return { key, ascending: sort?.key === key ? !sort.ascending : key === "name" };
}

const hostNames = new Intl.Collator("vi", { numeric: true, sensitivity: "base" });

export function sortResourceRows(rows: ReturnType<typeof resourceRows>, sort: HostSort) {
  if (!sort) return rows;
  const { key, ascending } = sort;
  const direction = ascending ? 1 : -1;
  return [...rows].sort((a, b) => {
    if (key === "name") return direction * hostNames.compare(nodeLabel(a.node), nodeLabel(b.node));
    const left = a[key], right = b[key];
    // Keep unavailable readings last even when sorting high to low.
    if (left === null || right === null) return Number(left === null) - Number(right === null);
    return direction * (left - right);
  });
}

export function resourceRows(nodes: Node[], histories: Histories, now: number) {
  return nodes.map(node => {
    const samples = histories[node.id] ?? [];
    const { time, stale } = sampleState(node, histories, now);
    const current = node.status === "online" && !stale;
    return {
      node, stale, time,
      cpu: current && validMetric(node.latestCpu) ? node.latestCpu : null,
      memory: current && validMetric(node.latestMemory) ? node.latestMemory : null,
      disk: current && validMetric(node.latestDisk) ? node.latestDisk : null,
      rx: current ? networkRate(samples, samples.length - 1, "rx") : null,
      tx: current ? networkRate(samples, samples.length - 1, "tx") : null,
    };
  });
}
