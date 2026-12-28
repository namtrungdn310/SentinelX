import { TrafficDot } from "./TrafficDot";
import { ingressDots, watchTraffic, type Dispatch } from "../lbTraffic";
import { pollLB } from "../pollLB";
import { nodeAddresses } from "../presentation";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Globe,
  Plus,
  Server,
  Settings2,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import {
  defaultProjectLBConfig,
  fetchProjectLBStatus,
  setProjectLBBackendState,
} from "../api";
import { nodeLabel, healthLabels, nodeHealth } from "../presentation";
import { LBPoolPickerModal } from "./LBPoolPickerModal";
import type {
  LBBackendRuntime,
  Node,
  NodeLBRoleType,
  Project,
  ProjectLBConfig,
  ProjectLBStatus,
} from "../types";
import type { SecurityToastPayload } from "./SecurityToast";

interface Props {
  lbRevision?: number;
  project: Project;
  projectNodes: Node[];
  onOpenConfig: () => void;
  onGoToHosts?: () => void;
  onUpdateProjectLB: (
    projectId: string,
    payload: { load_balancer: ProjectLBConfig; expected_load_balancer: ProjectLBConfig },
  ) => Promise<Project | void>;
  onUpdateNode: (
    nodeId: string,
    payload: {
      lb_role?: NodeLBRoleType;
      lb_backend_ip?: string;
      lb_backend_port?: number;
      lb_health_path?: string | null;
    },
  ) => Promise<Node | void>;
  onNotify?: (toast: SecurityToastPayload) => void;
  initialStatus?: ProjectLBStatus | null;
}

const BACKEND_SLOT_HEIGHT = 104;
const BACKEND_SLOT_GAP = 12;
const TOPOLOGY_PAD_Y = 0;

function branchState(backend: LBBackendRuntime, node: Node | undefined, enabled: boolean) {
  if (!enabled) return { tone: "paused", label: "LB đang tắt" };
  if (!backend.admin_enabled) return { tone: "warn", label: "Tạm ngắt" };
  if (backend.health_state === "checking") return { tone: "paused", label: "Đang kiểm tra" };
  if (backend.health_state === "unknown") return { tone: "paused", label: "Chờ đồng bộ" };
  if (backend.health_state === "recovering") return { tone: "warn", label: "Đang phục hồi" };
  if (!backend.is_healthy) {
    const label = node?.status === "offline" ? "Mất kết nối"
      : node?.status === "online" ? "Lỗi dịch vụ" : "Không phản hồi";
    return { tone: "crit", label };
  }
  return backend.health_state === "degraded"
    ? { tone: "warn", label: "Chưa ổn định" }
    : { tone: "ok", label: "Sẵn sàng" };
}

function probeErrorText(error: string) {
  const timeout = /^Timed out after (\d+(?:\.\d+)?)s$/.exec(error);
  if (timeout) {
    const seconds = Number(timeout[1]).toLocaleString("vi-VN", { maximumFractionDigits: 6 });
    return `Hết thời gian phản hồi (${seconds} giây)`;
  }
  return error.replace(/^Connection error: /, "Lỗi kết nối: ");
}

function HealthProbe({ backend, threshold }: { backend: LBBackendRuntime; threshold: number }) {
  const { consecutive_failures: failures, consecutive_successes: successes, last_health_error: error } = backend;
  if (failures > 0) {
    return (
      <>
        <span className="lb-probe-err">
          <ShieldAlert size={14} /> Lỗi {failures}/{threshold}
        </span>
        {error && <small className="lb-probe-detail">{probeErrorText(error)}</small>}
      </>
    );
  }
  if (!successes) return <>—</>;
  if (!backend.is_healthy) return <>Đang phục hồi ({successes} lần thành công)</>;
  return (
    <span className="lb-probe-ok">
      <CheckCircle2 size={14} /> OK ({successes} liên tiếp)
    </span>
  );
}

function buildEmptyProjectLBStatus(
  project: Project,
  projectNodes: Node[],
): ProjectLBStatus {
  const lb = project.load_balancer ?? defaultProjectLBConfig();
  const backendNodes = projectNodes.filter((n) => n.lb_role === "lb_backend");
  const backends: LBBackendRuntime[] = backendNodes.map((n) => ({
    name: nodeLabel(n),
    url: `http://${formatBackendHost(n.lb_backend_ip || n.ip_address)}:${n.lb_backend_port ?? 8080}`,
    node_id: n.id,
    weight: 1,
    health_path: n.lb_health_path || lb.health_path || "/health",
    is_healthy: false,
    admin_enabled: true,
    health_state: lb.enabled ? "unknown" : "disabled",
    in_flight: 0,
    total_requests: 0,
    success_requests: 0,
    error_requests: 0,
    consecutive_successes: 0,
    consecutive_failures: 0,
    last_health_check_at: null,
    last_health_error: null,
  }));
  return {
    project_id: project.id,
    enabled: Boolean(lb.enabled),
    lb_url: lb.lb_url ?? null,
    algorithm: lb.algorithm ?? "round_robin",
    reachable: false,
    sync_status: lb.enabled ? "syncing" : "disabled",
    sync_message: null,
    health_check: {
      enabled: true,
      path: lb.health_path || "/health",
      interval_seconds: lb.health_interval_seconds ?? 3,
      failure_threshold: lb.failure_threshold ?? 3,
      success_threshold: lb.success_threshold ?? 2,
    },
    total_backends: backends.length,
    healthy_backends: 0,
    routable_backends: 0,
    admin_disabled_backends: 0,
    total_in_flight: 0,
    total_requests: 0,
    total_success: 0,
    total_errors: 0,
    backends,
  };
}

export function LoadBalancerView({
  lbRevision = 0,
  project,
  projectNodes,
  onOpenConfig,
  onGoToHosts,
  onUpdateProjectLB,
  onUpdateNode,
  onNotify,
  initialStatus = null,
}: Props) {
  const headingId = useId();
  const [liveStatus, setLiveStatus] = useState<ProjectLBStatus | null>(initialStatus);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [pollFailure, setPollFailure] = useState<string | null>(null);
  const [lastSync, setLastSync] = useState<{ projectId: string; at: number } | null>(null);
  // Eligible already-registered & online project servers not yet in LB pool
  const eligibleActiveNodes = useMemo(
    () =>
      projectNodes.filter(
        (n) => n.lb_role !== "lb_backend" && n.status === "online" && nodeAddresses(n).length > 0,
      ),
    [projectNodes],
  );
  const unavailableNodes = useMemo(
    () =>
      projectNodes.filter(
        (n) => n.lb_role !== "lb_backend" && (n.status !== "online" || !nodeAddresses(n).length),
      ),
    [projectNodes],
  );
  const [isPickerOpen, setIsPickerOpen] = useState(false);

  const lbEnabled = Boolean(project.load_balancer?.enabled);
  const desiredAlgorithm = project.load_balancer?.algorithm ?? "round_robin";
  const algorithmName = desiredAlgorithm === "least_in_flight" ? "Least In-Flight" : "Round Robin";

  const refreshCounters = useRef<(() => void) | null>(null);
  const [dots, setDots] = useState<Dispatch[]>([]);
  const [trafficError, setTrafficError] = useState(false);
  const receiveStatus = useCallback((result: ProjectLBStatus) => {
    setLiveStatus(result);
    setLastSync({ projectId: result.project_id, at: Date.now() });
    setPollFailure(null);
  }, []);

  useEffect(() => {
    if (actionBusy) return;
    return pollLB(project.id, receiveStatus, err => {
      setPollFailure(err instanceof Error ? err.message : "Không thể lấy trạng thái LB.");
    }, refreshCounters);
  }, [actionBusy, lbEnabled, desiredAlgorithm, project.id, lbRevision, receiveStatus]);

  const fallbackStatus = useMemo(
    () => buildEmptyProjectLBStatus(project, projectNodes),
    [project, projectNodes],
  );

  const confirmed = liveStatus?.project_id === project.id && liveStatus.enabled === lbEnabled
    ? liveStatus : null;
  const stale = Boolean(pollFailure) || !confirmed;
  const status = lbEnabled && confirmed ? confirmed : fallbackStatus;
  // A status read from before Save can still say "synced" for the old algorithm.
  const pending = status.sync_status === "pending" ||
    (status.sync_status === "synced" && status.algorithm !== desiredAlgorithm);
  const ready = !stale && lbEnabled && status.reachable && !pending && status.sync_status === "synced";
  const confirmedOff = !stale && confirmed?.sync_status === "disabled";

  const lastApplied = useRef<ProjectLBConfig["algorithm"] | null>(null);
  useEffect(() => {
    if (!lbEnabled) lastApplied.current = null;
    if (!ready) return;
    if (lastApplied.current && lastApplied.current !== desiredAlgorithm) {
      onNotify?.({
        id: `lb-algorithm-${Date.now()}`,
        type: "settings",
        title: `Đã áp dụng ${algorithmName}`,
        message: `${project.name} dùng thuật toán mới cho các yêu cầu tiếp theo.`,
      });
    }
    lastApplied.current = desiredAlgorithm;
  }, [lbEnabled, ready, desiredAlgorithm, algorithmName, project.name, onNotify]);

  const destinations = status.backends.map(b => [b.node_id, b.url].join("=")).sort().join("|");
  useEffect(() => {
    if (!ready || !destinations) return;
    return watchTraffic(project.id, setDots, () => refreshCounters.current?.(), setTrafficError);
  }, [project.id, ready, destinations]);

  const nodeById = useMemo(
    () => new Map(projectNodes.map((n) => [n.id, n])),
    [projectNodes],
  );

  // Handlers
  const handleToggleLBEnabled = async (nextEnabled: boolean) => {
    if (actionBusy) return;
    setActionBusy("toggle");
    setError(null);
    const current = project.load_balancer ?? defaultProjectLBConfig();
    try {
      await onUpdateProjectLB(project.id, {
        load_balancer: { ...current, enabled: nextEnabled },
        expected_load_balancer: current,
      });
      const result = await fetchProjectLBStatus(project.id);
      receiveStatus(result);
      if (result.enabled !== nextEnabled) {
        setError("Cấu hình LB vừa thay đổi ở phiên khác. Hãy kiểm tra lại trạng thái.");
        return;
      }
      if (nextEnabled ? !result.reachable || result.sync_status !== "synced"
                      : result.sync_status !== "disabled") return;
      onNotify?.({
        id: `lb-toggle-${Date.now()}`,
        type: "defense",
        title: nextEnabled
          ? "Đã bật Load Balancer"
          : "Đã tắt Load Balancer",
        message: nextEnabled
          ? `${project.name} đã kích hoạt chia tải (${
              current.algorithm === "least_in_flight"
                ? "Least In-Flight"
                : "Round Robin"
            }).`
          : `${project.name} đã chuyển về giám sát máy chủ độc lập.`,
      });
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Không thể thay đổi trạng thái Load Balancer.",
      );
    } finally {
      setActionBusy(null);
    }
  };

  const handleToggleBackendAdminState = async (
    backend: LBBackendRuntime,
    nextEnabled: boolean,
  ) => {
    if (!backend.node_id || actionBusy || !ready) return;
    setActionBusy(`drain:${backend.node_id}`);
    setError(null);
    try {
      const res = await setProjectLBBackendState(
        project.id,
        backend.node_id,
        nextEnabled,
      );
      receiveStatus(res);
      const target = res.backends.find(item => item.node_id === backend.node_id);
      if (res.sync_status === "synced" && target?.admin_enabled !== nextEnabled) {
        setError("Máy chủ vừa thay đổi trạng thái nhận tải ở phiên khác.");
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Không thể thay đổi trạng thái nhận tải của backend.",
      );
    } finally {
      setActionBusy(null);
    }
  };

  const handleAddPoolItems = async (
    items: Array<{ nodeId: string; port: number; ip: string }>,
  ) => {
    if (!items.length || actionBusy) return;
    setActionBusy("add-node");
    setError(null);
    try {
      for (const item of items) {
        await onUpdateNode(item.nodeId, {
          lb_role: "lb_backend",
          lb_backend_ip: item.ip,
          lb_backend_port: item.port,
        });
      }
      onNotify?.({
        id: `lb-add-node-${Date.now()}`,
        type: "defense",
        title: "Đã đưa máy chủ vào LB Pool",
        message:
          items.length === 1
            ? `Đã thêm 1 máy chủ vào pool của ${project.name}.`
            : `Đã thêm ${items.length} máy chủ vào pool của ${project.name}.`,
      });
    } finally {
      setActionBusy(null);
    }
  };

  const handleRemoveFromPool = async (backend: LBBackendRuntime) => {
    if (!backend.node_id || actionBusy) return;
    setActionBusy(`remove:${backend.node_id}`);
    setError(null);
    try {
      await onUpdateNode(backend.node_id, { lb_role: "standalone" });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Không thể gỡ backend khỏi pool.",
      );
    } finally {
      setActionBusy(null);
    }
  };

  // Geometry for SVG traffic flow diagram matching fixed-height backend cards
  const backends = status.backends;
  const branches = backends.map(backend => {
    const linkedNode = backend.node_id ? nodeById.get(backend.node_id) : undefined;
    const { tone, label } = branchState(backend, linkedNode, lbEnabled);
    const isRoutable = ready && backend.admin_enabled && backend.is_healthy;
    return { backend, linkedNode, isRoutable, stateTone: tone, stateLabel: label };
  });
  // A real dispatch can precede the next health snapshot when a node recovers.
  const targets = new Set(backends.filter(b => ready && b.admin_enabled).map(b => b.node_id));
  const activeDots = dots.filter(dot => targets.has(dot.node));
  const rowCount = Math.max(1, backends.length);
  const svgHeight =
    TOPOLOGY_PAD_Y * 2 +
    rowCount * BACKEND_SLOT_HEIGHT +
    (rowCount - 1) * BACKEND_SLOT_GAP;
  const midY = svgHeight / 2;

  const successRate =
    status.total_requests > 0
      ? ((status.total_success / status.total_requests) * 100).toFixed(1)
      : "100.0";
  const ingressTargetHost = (status.lb_url || "LB Hệ thống")
    .replace(/^https?:\/\//, "")
    .replace(/\/$/, "");

  return (
    <section className="lb-view" aria-labelledby={headingId}>
      <h2 id={headingId} className="sr-only">
        Theo dõi và điều khiển Load Balancer
      </h2>

      {/* Top Unified Header Control Bar (always anchored in place) */}
      <div className="panel lb-header-bar">
        <div className="lb-header-identity">
          <div className="lb-status-cluster" role="status">
            <span
              className={`lb-conn-badge ${
                confirmedOff || stale ? "paused" : ready ? "online" : "offline"
              }`}
            >
              <i />
              {pollFailure ? "Dữ liệu cũ · đang kết nối lại"
                : confirmedOff ? "LB Đang tắt"
                : !lbEnabled ? "Chờ xác nhận tắt LB"
                : stale ? "Đang kiểm tra LB"
                : pending ? "Chờ đồng bộ cấu hình"
                : status.sync_status === "error" ? "Cấu hình cần kiểm tra"
                : status.reachable
                  ? "LB Đang hoạt động"
                  : "Mất kết nối LB"}
            </span>
            <span className="lb-url-chip font-mono" title="Endpoint Load Balancer">
              <Globe size={13} />
              {status.lb_url || "LB Hệ thống mặc định"}
            </span>
          </div>
          {confirmed?.sync_message && !pending && !ready && !confirmedOff && (
            <p className="lb-sync-warning">{confirmed.sync_message}</p>
          )}
        </div>

        {lbEnabled && lastSync?.projectId === project.id && (
          <span className="lb-updated-at">
            Cập nhật lúc{" "}
            <time dateTime={new Date(lastSync.at).toISOString()}>
              {new Date(lastSync.at).toLocaleTimeString("vi-VN", { hour12: false })}
            </time>
          </span>
        )}
        <div className="lb-header-actions">
          <button
            type="button"
            className="btn btn-outline"
            onClick={onOpenConfig}
            disabled={Boolean(actionBusy)}
          >
            <Settings2 size={14} /> Cấu hình
          </button>

          <div className="lb-switch-control">
            <span className="lb-switch-text">
              {actionBusy === "toggle"
                ? "Đang lưu…"
                : lbEnabled
                  ? "Bật"
                  : "Tắt"}
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={lbEnabled}
              aria-label="Bật hoặc tắt Load Balancer cho dự án"
              className={`lb-slider-track ${lbEnabled ? "is-on" : ""}`}
              onClick={() => void handleToggleLBEnabled(!lbEnabled)}
              disabled={Boolean(actionBusy)}
              title="Gạt sang phải để bật, sang trái để tắt Load Balancer"
            >
              <span className="lb-slider-thumb" />
            </button>
          </div>
        </div>
      </div>

      {pollFailure && (
        <div className="feedback-banner feedback-error" role="alert">
          <AlertTriangle size={16} aria-hidden="true" />
          <span>
            Không thể cập nhật trạng thái LB. {pollFailure}
            {lastSync?.projectId === project.id && " Số liệu hiển thị là lần cập nhật gần nhất."}
          </span>
        </div>
      )}
      {error && (
        <div className="feedback-banner feedback-error" role="alert">
          <AlertTriangle size={16} />
          <span>{error}</span>
        </div>
      )}

      {/* Animated Traffic Flow Topology Panel */}
      <div className="panel lb-topology-panel">
        <div className="panel-heading lb-topology-heading">
          <div>
            <h2>Luồng phân phối tải trực tiếp</h2>
            <p className="panel-sub">
              {confirmedOff ? "Đã ngừng phân phối yêu cầu mới."
                : !stale && pending ? `Đã lưu cấu hình. Đang chờ LB xác nhận ${algorithmName}.`
                : !ready ? "Đang xác minh trạng thái phân phối tải."
                : trafficError ? "Đang kết nối lại luồng yêu cầu. Các bộ đếm vẫn được cập nhật."
                : status.routable_backends === 0 ? "Chưa có máy chủ sẵn sàng nhận tải."
                : <>Yêu cầu được phân phối theo{" "}
                    <strong>{algorithmName}</strong>
                    {" "}đến các máy chủ sẵn sàng.</>}
            </p>
          </div>
        </div>

        {backends.length === 0 ? (
          <div className="lb-no-backends">
            <Server size={24} />
            <div>
              <strong>Pool hiện chưa có Backend Server nào</strong>
              <p>
                {eligibleActiveNodes.length > 0
                  ? `Có ${eligibleActiveNodes.length} máy chủ đã đăng ký & đang hoạt động sẵn sàng đưa vào LB Pool.`
                  : "Chưa có máy chủ đang hoạt động nào ngoài Pool. Kiểm tra kết nối Agent trong mục Tổng quan."}
              </p>
            </div>
            {eligibleActiveNodes.length > 0 ? (
              <button
                type="button"
                className="btn btn-primary"
                style={{ marginLeft: "auto" }}
                onClick={() => setIsPickerOpen(true)}
              >
                <Plus size={14} /> Chọn máy chủ vào Pool
              </button>
            ) : (
              onGoToHosts && (
                <button
                  type="button"
                  className="btn btn-outline"
                  style={{ marginLeft: "auto" }}
                  onClick={onGoToHosts}
                >
                  Xem máy chủ <ArrowRight size={14} />
                </button>
              )
            )}
          </div>
        ) : (
          <div className="lb-flow-canvas">
            <div className="lb-flow-grid">
              {/* Column 1: External Client Origin */}
              <div className="lb-stage-col lb-ingress-col">
                <div className="lb-node-card lb-ingress-card">
                  <strong>Client</strong>
                  <small className="lb-ingress-origin">
                    <span>Internet / LAN</span>
                    <span className="lb-ingress-dest font-mono">
                      → {ingressTargetHost}
                    </span>
                  </small>
                  <div className="lb-mini-stat">
                    <span>Tổng request</span>
                    <b className="font-mono">
                      {status.total_requests.toLocaleString("vi-VN")}
                    </b>
                  </div>
                </div>
              </div>

              {/* Column 2: SVG Connector 1 (Origin -> LB Hub) */}
              <div className="lb-connector-col" style={{ height: `${svgHeight}px` }}>
                <svg
                  className="lb-connector-svg"
                  viewBox={`0 0 120 ${svgHeight}`}
                  preserveAspectRatio="none"
                  aria-hidden="true"
                >
                  <path
                    d={`M 0 ${midY} L 120 ${midY}`}
                    vectorEffect="non-scaling-stroke"
                    className={`lb-flow-path ${
                      ready && status.routable_backends > 0
                        ? "lb-flow-path--ingress"
                        : "lb-flow-path--paused"
                    }`}
                  />
                  {ingressDots(activeDots).map(dot => (
                    <TrafficDot key={dot.start} dot={dot} midY={midY} />
                  ))}
                </svg>
              </div>

              {/* Column 3: Load Balancer Core Hub */}
              <div className="lb-stage-col lb-hub-col">
                <div
                  className={`lb-node-card lb-hub-card ${
                    !lbEnabled
                      ? "paused"
                      : ready && status.routable_backends > 0
                        ? "active"
                        : "degraded"
                  }`}
                >
                  <strong>
                    {!lbEnabled
                      ? "Tạm dừng"
                      : ready ? algorithmName : "Chưa xác nhận"}
                  </strong>
                  <small className="lb-hub-role">HTTP Reverse Proxy</small>
                  <div className="lb-hub-kpis">
                    <div>
                      <span>Đang xử lý</span>
                      <b className="font-mono">{lbEnabled ? status.total_in_flight : 0}</b>
                    </div>
                    <div>
                      <span>Sẵn sàng</span>
                      <b className="font-mono">
                        {lbEnabled ? status.routable_backends : 0}/{status.total_backends}
                      </b>
                    </div>
                    <div>
                      <span>Thành công</span>
                      <b className="font-mono">{lbEnabled ? `${successRate}%` : "—"}</b>
                    </div>
                  </div>
                </div>
              </div>

              {/* Column 4: SVG Connector 2 (LB Hub -> Each Backend) */}
              <div className="lb-connector-col" style={{ height: `${svgHeight}px` }}>
                <svg
                  className="lb-connector-svg"
                  viewBox={`0 0 160 ${svgHeight}`}
                  preserveAspectRatio="none"
                  aria-hidden="true"
                >
                  {branches.map(({ backend, isRoutable, stateTone }, index) => {
                    const by =
                      TOPOLOGY_PAD_Y +
                      index * (BACKEND_SLOT_HEIGHT + BACKEND_SLOT_GAP) +
                      BACKEND_SLOT_HEIGHT / 2;
                    const d = `M 0 ${midY} C 75 ${midY}, 85 ${by}, 160 ${by}`;
                    const isActiveTarget = isRoutable && backend.in_flight > 0;
                    return (
                      <g key={backend.url}>
                        <path
                          d={d}
                          vectorEffect="non-scaling-stroke"
                          className={`lb-flow-path ${
                            isRoutable
                              ? isActiveTarget
                                ? "lb-flow-path--highlight"
                                : "lb-flow-path--active"
                              : `lb-flow-path--${stateTone}`
                          }`}
                        />
                        {activeDots.filter(dot => dot.node === backend.node_id).map(dot => (
                          <TrafficDot key={dot.start} dot={dot} midY={midY} targetY={by} />
                        ))}
                      </g>
                    );
                  })}
                </svg>
                {branches.map(({ backend, isRoutable, stateTone, stateLabel }, index) => {
                  if (isRoutable || !lbEnabled) return null;
                  const by =
                    TOPOLOGY_PAD_Y +
                    index * (BACKEND_SLOT_HEIGHT + BACKEND_SLOT_GAP) +
                    BACKEND_SLOT_HEIGHT / 2;
                  const topPct = (((midY + by) / 2) / svgHeight) * 100;
                  return (
                    <span
                      key={backend.url}
                      className={`lb-lane-cut-badge ${stateTone}`}
                      style={{ top: `${topPct}%` }}
                      aria-hidden="true"
                    >
                      {stateLabel}
                    </span>
                  );
                })}
              </div>

              {/* Column 5: Backend Pool Cards */}
              <div className="lb-stage-col lb-backends-col">
                {branches.map(({ backend, linkedNode, isRoutable, stateTone, stateLabel }) => {
                  const recent = activeDots.some(dot => dot.node === backend.node_id);
                  const loadPercent = lbEnabled
                    ? Math.min(100, backend.in_flight * 14)
                    : 0;
                  const lastActive = isRoutable && status.routable_backends <= 1;
                  const isBusy =
                    actionBusy === `drain:${backend.node_id ?? backend.url}`;

                  return (
                    <div
                      key={backend.url}
                      className={`lb-backend-card tone-${stateTone} ${
                        isRoutable && backend.in_flight > 0
                          ? "is-target"
                          : ""
                      }`}
                      style={{ height: `${BACKEND_SLOT_HEIGHT}px` }}
                    >
                      <div className="lb-backend-card-top">
                        <div className="lb-backend-identity">
                          <strong>{linkedNode ? nodeLabel(linkedNode) : backend.name}</strong>
                          <span className="font-mono">
                            {backend.url.replace(/^https?:\/\//, "")}
                          </span>
                        </div>
                        <span className={`lb-state-pill tone-${stateTone}`}>
                          {stateLabel}
                        </span>
                      </div>

                      <div className="lb-inflight-label">
                        <span>In-flight: {backend.in_flight}</span>
                        <span className={recent ? "font-mono lb-recent-requests" : "font-mono"}>
                          {backend.total_requests.toLocaleString("vi-VN")} req
                          {backend.error_requests > 0
                            ? ` · ${backend.error_requests} err`
                            : ""}
                        </span>
                      </div>

                      <div className="lb-backend-card-bottom">
                        <div className="lb-inflight-track">
                          <div
                            className={`lb-inflight-fill ${
                              isRoutable ? "active" : "inactive"
                            }`}
                            style={{ width: `${loadPercent}%` }}
                          />
                        </div>

                        <div className="lb-card-actions">
                          {lbEnabled && backend.node_id && (
                            <button
                              type="button"
                              className={`btn-xs ${
                                backend.admin_enabled
                                  ? "btn-outline"
                                  : "btn-primary"
                              }`}
                              disabled={Boolean(actionBusy) || !ready || lastActive}
                              aria-busy={isBusy}
                              title={
                                lastActive
                                  ? "Không thể tạm rút backend hoạt động cuối cùng (hãy Tắt LB nếu muốn ngừng chia tải)"
                                  : undefined
                              }
                              onClick={() =>
                                void handleToggleBackendAdminState(
                                  backend,
                                  !backend.admin_enabled,
                                )
                              }
                            >
                              {isBusy
                                ? backend.admin_enabled ? "Đang rút…" : "Đang bật…"
                                : backend.admin_enabled ? "Tạm rút" : "Bật lại"}
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}
        {backends.length === 1 && (
          <div className="lb-single-backend-hint">
            <AlertTriangle size={14} />
            <span>
              Pool hiện mới có <strong>1 backend</strong> — hãy thêm ít nhất 2 máy
              chủ vào pool để Load Balancer chia tải luân phiên và dự phòng lỗi.
            </span>
          </div>
        )}
      </div>

      {/* Pool Health Diagnostics & Node Membership */}
      <div className="panel lb-pool-panel">
        <div className="panel-heading">
          <div>
            <h2>Kiểm tra tình trạng máy chủ</h2>
            <p className="panel-sub">
              Kiểm tra mỗi {status.health_check.interval_seconds} giây. Tạm ngừng gửi yêu cầu sau{" "}
              {status.health_check.failure_threshold ?? fallbackStatus.health_check.failure_threshold} lần thất bại liên tiếp và gửi lại sau ít nhất{" "}
              {status.health_check.success_threshold} lần thành công liên tiếp.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setIsPickerOpen(true)}
            disabled={Boolean(actionBusy)}
          >
            <Plus size={14} /> Chọn máy chủ vào Pool
            {eligibleActiveNodes.length > 0 && (
              <span className="lb-btn-count">{eligibleActiveNodes.length}</span>
            )}
          </button>
        </div>

        {backends.length > 0 && (
          <div className="lb-diagnostics-table-wrap">
            <table className="lb-diagnostics-table">
              <thead>
                <tr>
                  <th>Backend Node</th>
                  <th>Endpoint</th>
                  <th>Health Probe</th>
                  <th>Trạng thái Agent</th>
                  <th className="align-right">Pool</th>
                </tr>
              </thead>
              <tbody>
                {backends.map((backend) => {
                  const linkedNode = backend.node_id
                    ? nodeById.get(backend.node_id)
                    : undefined;
                  return (
                    <tr key={backend.url}>
                      <td>
                        <strong>{linkedNode ? nodeLabel(linkedNode) : backend.name}</strong>
                      </td>
                      <td className="font-mono">
                        {backend.url}
                        <small className="lb-sub-path">
                          {backend.health_path || status.health_check.path || fallbackStatus.health_check.path}
                        </small>
                      </td>
                      <td>
                        <HealthProbe backend={backend} threshold={status.health_check.failure_threshold ?? fallbackStatus.health_check.failure_threshold} />
                      </td>
                      <td>
                        {linkedNode ? (
                          <span className={`status-badge ${nodeHealth(linkedNode)}`}>
                            <i />
                            {healthLabels[nodeHealth(linkedNode)]}
                          </span>
                        ) : (
                          <span className="status-badge unknown">
                            <i />
                            Không rõ
                          </span>
                        )}
                      </td>
                      <td className="align-right">
                        {backend.node_id && (
                          <button
                            type="button"
                            className="btn-xs btn-outline lb-remove-btn"
                            onClick={() => void handleRemoveFromPool(backend)}
                            disabled={Boolean(actionBusy)}
                            title="Chuyển node này về Standalone (gỡ khỏi Load Balancer pool)"
                          >
                            <Trash2 size={12} /> Gỡ
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <LBPoolPickerModal
        key={isPickerOpen ? project.id : "picker-closed"}
        isOpen={isPickerOpen}
        projectName={project.name}
        eligibleNodes={eligibleActiveNodes}
        unavailableCount={unavailableNodes.length}
        busy={actionBusy === "add-node"}
        onClose={() => setIsPickerOpen(false)}
        onConfirmAdd={handleAddPoolItems}
      />
    </section>
  );
}

function formatBackendHost(ip: string) {
  return ip.includes(":") ? `[${ip}]` : ip;
}
