import { useCallback, useEffect, useRef, useState } from "react";
import {
  fetchDefenseActions,
  fetchIncidents,
  fetchNodeMetrics,
  fetchNodes,
  fetchProjects,
  seedDefaultPolicies,
  createProject as apiCreateProject,
  updateProject as apiUpdateProject,
  updateNode as apiUpdateNode,
  deleteNode as apiDeleteNode,
} from "./api";
import { connectionChange, isJournalEvent, isNotableEvent, mergeEvents, signalTime } from "./events";
import type {
  DefenseAction,
  Incident,
  MetricSample,
  Node,
  PresetProfileType,
  Project,
  ProjectLBConfig,
  RealtimeMessage,
} from "./types";
import { createSyncQueue, type Scope } from "./realtimeSync";
import { useWebSocket } from "./useWebSocket";
import { trackOfflineSample } from "./overview";
import { mergeSamples, overviewSampleLimit } from "./telemetry";
import type { SecurityToastPayload } from "./components/SecurityToast";

// Scope before paging so a long history cannot hide active incidents or rules.
async function fetchOpenIncidents() {
  const pages = await Promise.all(["DETECTED", "MITIGATING"].map(status =>
    fetchIncidents({ status, limit: 100, allPages: true })));
  return [...new Map(pages.flat().map(item => [item.id, item])).values()];
}

function fetchAppliedActions() {
  return fetchDefenseActions({ status: "APPLIED", limit: 100, allPages: true });
}

function metricFields(latest: MetricSample) {
  return {
    latestCpu: latest.cpu_percent,
    latestMemory: latest.memory_percent,
    latestDisk: latest.disk_percent ?? undefined,
    latestRxBytes: latest.network_rx_bytes ?? undefined,
    latestTxBytes: latest.network_tx_bytes ?? undefined,
  };
}

interface Snapshot {
  signals: Record<string, { at: number; request: number }>;
  projects: Project[];
  nodes: Node[];
  events: RealtimeMessage[];
  notableEvents: RealtimeMessage[];
  histories: Record<string, MetricSample[]>;
}

const EMPTY_SNAPSHOT: Snapshot = {
  signals: {},
  projects: [],
  nodes: [],
  events: [],
  notableEvents: [],
  histories: {},
};

export function useInfrastructure() {
  const [snapshot, setSnapshot] = useState<Snapshot>(EMPTY_SNAPSHOT);
  const [isRefreshing, setIsRefreshing] = useState(true);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState({ incidents: false, actions: false });
  const [chartRequest, setChartRequest] = useState<{
    nodeId: string;
    loading: boolean;
    error: string | null;
  } | null>(null);
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [incidentRevision, setIncidentRevision] = useState(0);
  const [defenseActions, setDefenseActions] = useState<DefenseAction[]>([]);
  const [securityToasts, setSecurityToasts] = useState<SecurityToastPayload[]>([]);

  const queue = useRef<ReturnType<typeof createSyncQueue> | null>(null);
  const [policyRevision, setPolicyRevision] = useState(0);
  const [settingsRevision, setSettingsRevision] = useState(0);
  const [lbRevision, setLbRevision] = useState(0);
  const securityVersion = useRef(0);
  const inventoryVersion = useRef(0);
  const requestSync = useCallback((scope: Scope) => {
    if (scope === "incidents") securityVersion.current++;
    if (scope === "inventory" || scope === "settings") inventoryVersion.current++;
    queue.current?.request(scope);
  }, []);
  const requestId = useRef(0);
  const pendingNames = useRef(new Map<string, string | null>());
  const applyName = useCallback((nodeId: string, display_name: string | null) => {
    pendingNames.current.set(nodeId, display_name);
    setSnapshot(prev => ({
      ...prev,
      nodes: prev.nodes.map(n => n.id === nodeId ? { ...n, display_name } : n),
    }));
  }, []);
  const historyRequestId = useRef(0);

  const pushSecurityToast = useCallback((toast: SecurityToastPayload) => {
    setSecurityToasts((previous) => {
      const filtered =
        toast.type === "settings"
          ? previous.filter((item) => item.type !== "settings")
          : previous;
      return [...filtered, toast].slice(-3);
    });
  }, []);

  const dismissSecurityToast = useCallback((toastId?: string) => {
    if (!toastId) {
      setSecurityToasts([]);
      return;
    }
    setSecurityToasts((previous) => previous.filter((item) => item.id !== toastId));
  }, []);

  const handleMessage = useCallback(
    (message: RealtimeMessage) => {
      if (message.event === "pong") return;
      if (message.event === "dashboard_changed") {
        const scope = message.data.scope;
        if (scope === "inventory" || scope === "policies" || scope === "settings" ||
            scope === "incidents" || scope === "lb") requestSync(scope);
        return;
      }
      if (message.event === "node_renamed") {
        const { node_id, display_name } = message.data;
        if (node_id && (display_name === null || typeof display_name === "string")) {
          applyName(node_id, display_name);
        }
        return;
      }

      if (message.event === "incident_alert") {
        requestSync("incidents");
        pushSecurityToast({
          id: `toast-inc-${Date.now()}`,
          type: "incident",
          title: message.data.attacker_ip ? "Phát hiện sự cố mạng" : "Phát hiện sự cố tài nguyên",
          message: String(
            message.data.summary ||
              message.data.title ||
              "Hệ thống vừa ghi nhận bất thường.",
          ),
          attackerIp:
            typeof message.data.attacker_ip === "string"
              ? message.data.attacker_ip
              : null,
          severity:
            typeof message.data.severity === "string"
              ? message.data.severity
              : "CRITICAL",
          targetView: "incidents",
        });
      } else if (message.event === "incident_update") {
        requestSync("incidents");
        const updatedId = typeof message.data.id === "string" ? message.data.id : null;
        if (updatedId) {
          setIncidents((prev) =>
            prev.map((item) =>
              item.id === updatedId
                ? {
                    ...item,
                    status:
                      typeof message.data.status === "string"
                        ? (message.data.status as Incident["status"])
                        : item.status,
                    severity:
                      typeof message.data.severity === "string"
                        ? (message.data.severity as Incident["severity"])
                        : item.severity,
                    summary:
                      typeof message.data.summary === "string"
                        ? message.data.summary
                        : item.summary,
                    attacker_ip:
                      typeof message.data.attacker_ip === "string"
                        ? message.data.attacker_ip
                        : item.attacker_ip,
                    resolved_at:
                      typeof message.data.resolved_at === "string"
                        ? message.data.resolved_at
                        : message.data.resolved_at === null
                          ? null
                          : item.resolved_at,
                    defense_status:
                      message.data.defense_status === "DELIVERY_FAILED" ||
                      message.data.defense_status === "EXECUTION_FAILED"
                        ? message.data.defense_status
                        : message.data.status && message.data.status !== "DETECTED"
                          ? null
                          : item.defense_status,
                  }
                : item,
            ),
          );
        }
      } else if (message.event === "defense_action_created") {
        requestSync("incidents");
        const actionType = String(message.data.action_type ?? "");
        const actionStatus = String(message.data.status ?? "PENDING");
        const targetIp =
          typeof message.data.target_ip === "string" ? message.data.target_ip : null;
        if (actionType === "UNBLOCK_IP_NFTABLES") {
          pushSecurityToast({
            id: `toast-def-${Date.now()}`,
            type: "defense",
            title: "Đã tạo lệnh gỡ chặn IP",
            message: "Đang chờ Agent gỡ quy tắc trên nftables",
            attackerIp: targetIp,
            targetView: "defense",
          });
        } else if (["RESTART_SERVICE", "CLEAR_OS_CACHE", "RESTART_WORKLOAD", "CLEAR_APP_CACHE"].includes(actionType)) {
          pushSecurityToast({
            id: `toast-def-${Date.now()}`,
            type: "defense",
            title: "Đã xếp hàng lệnh khôi phục",
            message: "Đang chờ Agent thực thi khôi phục dịch vụ",
            targetView: "incidents",
          });
        } else if (actionType === "BLOCK_IP_NFTABLES" && ["APPLIED","PENDING","SENT"].includes(actionStatus)) {
          pushSecurityToast({
            id: `toast-def-${Date.now()}`,
            type: "defense",
            title: actionStatus === "APPLIED" ? "Tường lửa đã kích hoạt" : "Lệnh tường lửa mới",
            message:
              actionStatus === "APPLIED"
                ? "Agent đã xác nhận chặn IP"
                : "Chờ Agent xác nhận chặn IP",
            attackerIp: targetIp,
            targetView: "defense",
          });
        }
      } else if (message.event === "defense_action_updated") {
        requestSync("incidents");
        const actionType = String(message.data.action_type ?? "");
        const actionStatus = String(message.data.status ?? "");
        if (["RESTART_WORKLOAD", "CLEAR_APP_CACHE"].includes(actionType) &&
            ["APPLIED", "FAILED", "SKIPPED", "EXPIRED"].includes(actionStatus)) {
          pushSecurityToast({
            id: `toast-recovery-${Date.now()}`,
            type: "defense",
            title: actionType === "RESTART_WORKLOAD" ? "Khởi động lại dịch vụ" : "Dọn bộ nhớ đệm danh mục",
            message: actionStatus === "APPLIED" ? "Agent đã thực thi lệnh. Hệ thống đang theo dõi các mẫu tiếp theo." :
              actionStatus === "SKIPPED" ? "Agent đã bỏ qua vì tác vụ không còn đủ điều kiện." :
              actionStatus === "EXPIRED" ? "Lệnh đã hết hạn." : "Khôi phục thất bại. Xem chi tiết sự cố.",
            targetView: "incidents",
          });
        } else if (actionStatus === "APPLIED" && actionType === "BLOCK_IP_NFTABLES") {
          pushSecurityToast({
            id: `toast-def-ack-${Date.now()}`,
            type: "defense",
            title: "Tường lửa đã kích hoạt",
            message: "Agent đã áp dụng lệnh chặn IP vào nftables",
            attackerIp:
              typeof message.data.target_ip === "string" ? message.data.target_ip : null,
            targetView: "defense",
          });
        }
      } else if (
        message.event === "defense_action_reverted" ||
        message.event === "recovery_completed"
      ) {
        requestSync("incidents");
      }

      if (message.event === "network_feature_update") return;

      if (message.event === "node_status" && message.data.previous_status === "unenrolled" &&
          message.data.status === "online") requestSync("inventory");
      const request = requestId.current;
      setSnapshot((previous) => {
        const { node_id: nodeId, samples } = message.data;
        const merged = nodeId && samples?.length
          ? mergeSamples(previous.histories[nodeId] ?? [], samples)
          : undefined;
        const latest = merged?.at(-1);
        const signal = signalTime(message);
        const last = nodeId ? previous.signals[nodeId]?.at : undefined;
        const accepted = Number.isFinite(signal) && (last === undefined || signal >= last);
        const nodes = previous.nodes.map((node) => {
          if (node.id !== nodeId || !accepted) return node;
          if (message.event === "metric_update" && latest) {
            return {
              ...node,
              status: "online" as const,
              last_seen:
                typeof message.data.received_at === "string"
                  ? message.data.received_at
                  : message.timestamp,
              ...metricFields(latest),
            };
          }
          const rawStatus = message.data.status;
          if (
            message.event === "node_status" &&
            (rawStatus === "online" || rawStatus === "offline" || rawStatus === "unenrolled")
          ) {
            const nextStatus = rawStatus as Node["status"];
            return trackOfflineSample(node, {
              ...node,
              status: nextStatus,
              ip_address: typeof message.data.ip_address === "string" ? message.data.ip_address
                : message.data.ip_address === null ? "" : node.ip_address,
              os_info: typeof message.data.os_info === "string" ? message.data.os_info : node.os_info,
              hostname: typeof message.data.hostname === "string" ? message.data.hostname : node.hostname,
              agent_capabilities: message.data.agent_capabilities && typeof message.data.agent_capabilities === "object"
                ? message.data.agent_capabilities as Record<string, unknown> : node.agent_capabilities,
              last_seen:
                typeof message.data.last_seen === "string"
                  ? message.data.last_seen
                  : node.last_seen,
            }, previous.histories[node.id]);
          }
          return node;
        });
        // A metric may be the first signal after a loss. Log the transition once,
        // even when the corresponding node_status arrives afterwards.
        const index = previous.nodes.findIndex(node => node.id === nodeId);
        const change = message.event === "node_status" && isNotableEvent(message)
          ? message
          : index < 0 ? null : connectionChange(previous.nodes[index], nodes[index], message.timestamp);
        const incoming = isJournalEvent(message) ? [message] : [];
        const notable = change ? [change] : incoming.filter(isNotableEvent);
        return {
          ...previous,
          signals: nodeId && accepted ? { ...previous.signals, [nodeId]: { at: signal, request } } : previous.signals,
          nodes,
          events: incoming.length ? mergeEvents(incoming, previous.events) : previous.events,
          notableEvents: notable.length ? mergeEvents(notable, previous.notableEvents) : previous.notableEvents,
          histories:
            nodeId && merged
              ? {
                  ...previous.histories,
                  [nodeId]: merged,
                }
              : previous.histories,
        };
      });
    },
    [pushSecurityToast, applyName, requestSync],
  );

  const { isConnected, latencyMs } = useWebSocket({
    onMessage: handleMessage,
    enabled: true,
  });

  const readSnapshot = useCallback(async () => {
    const security = securityVersion.current;
    const inventory = inventoryVersion.current;
    const ticket = ++requestId.current;
    pendingNames.current.clear();
    setIsRefreshing(true);
    try {
      const [projects, nodes] = await Promise.all([fetchProjects(), fetchNodes()]);
      if (ticket !== requestId.current) return;
      // Publish project switches without waiting for every node's metric history.
      if (inventory === inventoryVersion.current) {
        setSnapshot(previous => ({ ...previous, projects }));
      }
      const [metrics, loadedIncidents, loadedDefenseActions] = await Promise.all([
        Promise.allSettled(nodes.map((node) => fetchNodeMetrics(node.id, overviewSampleLimit))),
        fetchOpenIncidents().catch(() => null),
        fetchAppliedActions().catch(() => null),
      ]);
      if (ticket !== requestId.current) return;

      if (security === securityVersion.current) {
        setUnavailable({ incidents: loadedIncidents === null, actions: loadedDefenseActions === null });
      }
      if (security === securityVersion.current && loadedIncidents !== null) {
        setIncidents(loadedIncidents);
      }
      if (security === securityVersion.current && loadedDefenseActions !== null) {
        setDefenseActions(loadedDefenseActions);
      }

      if (inventory !== inventoryVersion.current) return;
      // A rename can arrive while the earlier REST snapshot is loading.
      const names = new Map(pendingNames.current);
      setSnapshot((previous) => {
        const histories: Record<string, MetricSample[]> = {};
        const signals: Snapshot["signals"] = {};
        const live = new Map(previous.nodes.map(n => [n.id, n]));
        const hydratedNodes = nodes.map((node, index) => {
          if (names.has(node.id)) node = { ...node, display_name: names.get(node.id) };
          const seen = Date.parse(node.last_seen ?? "");
          const last = previous.signals[node.id];
          if (last && !(seen > last.at)) signals[node.id] = last;
          else if (Number.isFinite(seen)) signals[node.id] = { at: seen, request: 0 };
          const updated = live.get(node.id);
          // Only prefer WS updates delivered during this fetch. A later REST
          // refresh can independently establish that a host has gone offline.
          if (updated && last?.request === ticket && !(seen > last.at)) {
            node = { ...node, hostname: updated.hostname, ip_address: updated.ip_address, os_info: updated.os_info, status: updated.status, last_seen: updated.last_seen, agent_capabilities: updated.agent_capabilities };
          }
          const result = metrics[index];
          const samples = result.status === "fulfilled" ? result.value.samples : [];
          histories[node.id] = mergeSamples(previous.histories[node.id] ?? [], samples);
          const latest = histories[node.id].at(-1);
          return trackOfflineSample(
            updated, latest ? { ...node, ...metricFields(latest) } : node, histories[node.id],
          );
        });
        return {
          projects: previous.projects,
          signals,
          nodes: hydratedNodes,
          histories,
          events: previous.events,
          notableEvents: previous.notableEvents,
        };
      });
      setConnectionError(null);
      if (metrics.some(result => result.status === "rejected")) {
        setConnectionError("Chưa tải đủ mẫu tài nguyên. Hệ thống sẽ tự đồng bộ lại.");
      } else if (loadedIncidents === null || loadedDefenseActions === null) {
        setConnectionError(
          "Đã kết nối Controller nhưng một phần dữ liệu bảo mật chưa tải được. Hệ thống sẽ tự đồng bộ lại.",
        );
      }
    } catch (err) {
      if (ticket === requestId.current) {
        setUnavailable({ incidents: true, actions: true });
        const detail = err instanceof Error ? ` (${err.message})` : "";
        setConnectionError(
          `Chưa thể kết nối Controller.${detail} Kiểm tra dịch vụ backend rồi thử lại.`,
        );
      }
    } finally {
      if (ticket === requestId.current) setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    let disposed = false;
    const sync = createSyncQueue(async scopes => {
      const full = scopes.has("full");
      const settings = full || scopes.has("settings");
      const inventory = settings || scopes.has("inventory");
      const policies = full || scopes.has("policies");
      if (policies) setPolicyRevision(n => n + 1);
      if (settings) setSettingsRevision(n => n + 1);
      if (inventory || scopes.has("lb")) setLbRevision(n => n + 1);
      if (inventory || scopes.has("incidents") || policies) setIncidentRevision(n => n + 1);
      if (inventory) {
        await readSnapshot();
      } else if (scopes.has("incidents")) {
        const version = securityVersion.current;
        const [items, actions] = await Promise.all([
          fetchOpenIncidents().catch(() => null), fetchAppliedActions().catch(() => null),
        ]);
        if (disposed || version !== securityVersion.current) return;
        if (items) setIncidents(items);
        if (actions) setDefenseActions(actions);
        setUnavailable({ incidents: !items, actions: !actions });
      }
    });
    queue.current = sync;
    const cancelRequests = () => {
      requestId.current++;
      historyRequestId.current++;
    };
    return () => {
      disposed = true;
      sync.dispose();
      queue.current = null;
      cancelRequests();
    };
  }, [readSnapshot]);

  useEffect(() => {
    const reconcile = () => {
      if (!document.hidden) requestSync("full");
    };
    // Allow the first socket handshake to finish before starting the REST fallback.
    const initial = window.setTimeout(reconcile, isConnected ? 0 : 300);
    const periodic = window.setInterval(reconcile, isConnected ? 60000 : 5000);
    document.addEventListener("visibilitychange", reconcile);
    window.addEventListener("online", reconcile);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(periodic);
      document.removeEventListener("visibilitychange", reconcile);
      window.removeEventListener("online", reconcile);
    };
  }, [isConnected, requestSync]);

  useEffect(() => {
    if (!isConnected || (!connectionError && !unavailable.incidents && !unavailable.actions)) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) requestSync("full");
    }, 5000);
    return () => window.clearInterval(timer);
  }, [isConnected, connectionError, unavailable.incidents, unavailable.actions, requestSync]);

  const loadHistory = useCallback(async (nodeId: string, limit: number) => {
    const ticket = ++historyRequestId.current;
    setChartRequest({ nodeId, loading: true, error: null });
    try {
      const response = await fetchNodeMetrics(nodeId, limit);
      if (ticket !== historyRequestId.current) return;
      setSnapshot(previous => {
        const history = mergeSamples(previous.histories[nodeId] ?? [], response.samples);
        const latest = history.at(-1);
        return {
          ...previous,
          nodes: previous.nodes.map(node => node.id === nodeId && latest
            ? trackOfflineSample(node, { ...node, ...metricFields(latest) }, history) : node),
          histories: { ...previous.histories, [nodeId]: history },
        };
      });
      setChartRequest(null);
    } catch (err) {
      if (ticket === historyRequestId.current) {
        setChartRequest({
          nodeId,
          loading: false,
          error:
            err instanceof Error
              ? err.message
              : "Không tải được lịch sử mẫu dữ liệu. Vui lòng thử lại.",
        });
      }
    }
  }, []);

  const syncProjectDefenseActions = useCallback(
    (nodeIds: string[], items: DefenseAction[]) => {
      const idSet = new Set(nodeIds);
      setDefenseActions((prev) => {
        const others = prev.filter((act) => !idSet.has(act.node_id));
        return [...items, ...others];
      });
    },
    [],
  );

  const syncProjectIncidents = useCallback(
    (projectId: string | null, items: Incident[]) => {
      setIncidents((prev) => {
        if (!projectId) return items;
        const others = prev.filter((inc) => inc.project_id !== projectId);
        return [...items, ...others];
      });
    },
    [],
  );

  const syncNodeSettings = useCallback(
    (nodeIds: string[], profile: PresetProfileType, updatedAt: string) => {
      const idSet = new Set(nodeIds);
      setSnapshot((prev) => ({
        ...prev,
        nodes: prev.nodes.map((n) =>
          idSet.has(n.id)
            ? {
                ...n,
                agent_capabilities: {
                  ...(n.agent_capabilities ?? {}),
                  settings: {
                    active_profile: profile,
                    updated_at: updatedAt,
                    updated_by: "operator@sentinelx.local",
                  },
                },
              }
            : n,
        ),
      }));
    },
    [],
  );

  const addNode = (node: Node) =>
    setSnapshot((previous) => ({
      ...previous,
      nodes: previous.nodes.some(n => n.id === node.id) ? previous.nodes : [node, ...previous.nodes],
    }));

  const createProject = async (
    name: string,
    description?: string,
    loadBalancer?: ProjectLBConfig,
  ): Promise<Project> => {
    const created = await apiCreateProject(name, description, loadBalancer);
    await seedDefaultPolicies(created.id).catch(() => null);
    setSnapshot((prev) => ({
      ...prev,
      projects: prev.projects.some(p => p.id === created.id) ? prev.projects : [...prev.projects, created],
    }));
    return created;
  };

  const updateProject = async (
    projectId: string,
    payload: Parameters<typeof apiUpdateProject>[1],
  ): Promise<Project> => {
    let updated: Project;
    try {
      updated = await apiUpdateProject(projectId, payload);
    } catch (error) {
      if (payload.load_balancer) requestSync("inventory");
      throw error;
    }
    if (payload.load_balancer) requestSync("inventory");
    setSnapshot((prev) => ({
      ...prev,
      projects: prev.projects.map((p) => (p.id === projectId ? updated : p)),
    }));
    return updated;
  };

  const updateNode = async (
    nodeId: string,
    payload: Parameters<typeof apiUpdateNode>[1],
  ): Promise<Node> => {
    const updated = await apiUpdateNode(nodeId, payload);
    if ("display_name" in payload && Object.keys(payload).length === 1) {
      applyName(nodeId, updated.display_name ?? null);
      return updated;
    }
    setSnapshot((prev) => ({
      ...prev,
      nodes: prev.nodes.map(n => n.id === nodeId
        ? trackOfflineSample(n, { ...n, ...updated }, prev.histories[n.id]) : n),
    }));
    return updated;
  };

  const deleteNode = async (nodeId: string): Promise<void> => {
    await apiDeleteNode(nodeId);
    setSnapshot((prev) => {
      const nextHistories = { ...prev.histories };
      delete nextHistories[nodeId];
      return {
        ...prev,
        nodes: prev.nodes.filter((n) => n.id !== nodeId),
        histories: nextHistories,
      };
    });
    setDefenseActions((prev) => prev.filter((a) => a.node_id !== nodeId));
  };

  return {
    ...snapshot,
    isRefreshing,
    connectionError,
    unavailable,
    chartRequest,
    isConnected,
    latencyMs,
    incidents,
    incidentRevision,
    defenseActions,
    securityToasts,
    pushSecurityToast,
    dismissSecurityToast,
    policyRevision,
    settingsRevision,
    lbRevision,
    loadData: () => requestSync("full"),
    loadHistory,
    addNode,
    createProject,
    updateProject,
    updateNode,
    deleteNode,
    syncProjectIncidents,
    syncProjectDefenseActions,
    syncNodeSettings,
  };
}
