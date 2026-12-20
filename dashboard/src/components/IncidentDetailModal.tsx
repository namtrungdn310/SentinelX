import { useId, useState, useEffect } from "react";
import {
  Activity,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  Globe,
  HardDrive,
  ShieldAlert,
  X,
} from "lucide-react";
import type { DefenseAction, DefensePolicy, Incident, IncidentDetail, Node } from "../types";
import {
  cancelDefenseAction,
  fetchDefenseActions,
  fetchIncidentDetail,
  revertDefenseAction,
  updateIncident,
} from "../api";
import {
  classifyIncidentHandling,
  formatBytes,
  formatPortRanges,
  resolveIncidentDefenseFailure,
  severityLabel,
} from "../presentation";
import { Modal } from "./Modal";
import type { SecurityToastPayload } from "./SecurityToast";

interface Props {
  incident: Incident | null;
  isOpen: boolean;
  onClose: () => void;
  onIncidentUpdated?: (updated: Incident) => void;
  onNotify?: (toast: SecurityToastPayload) => void;
  nodes?: Node[];
  policies?: DefensePolicy[];
  defenseActions?: DefenseAction[];
  initialDetail?: IncidentDetail | null;
}

export function IncidentDetailModal({
  incident,
  isOpen,
  onClose,
  onIncidentUpdated,
  onNotify,
  nodes,
  policies,
  defenseActions,
  initialDetail,
}: Props) {
  const id = useId();
  const [detail, setDetail] = useState<IncidentDetail | null>(initialDetail ?? null);
  const [loading, setLoading] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!incident || initialDetail) return;
    let isMounted = true;
    const timer = window.setTimeout(() => {
      setLoading(true);
      void fetchIncidentDetail(incident.id)
        .then((data) => {
          if (isMounted) setDetail(data);
        })
        .catch((err: unknown) => {
          if (isMounted) setError(err instanceof Error ? err.message : "Lỗi tải chi tiết sự cố");
        })
        .finally(() => {
          if (isMounted) setLoading(false);
        });
    }, 0);

    return () => {
      isMounted = false;
      window.clearTimeout(timer);
    };
  }, [incident, initialDetail]);

  if (!isOpen || !incident) return null;

  const handleResolve = async () => {
    try {
      setResolving(true);
      setError(null);

      const actions = await fetchDefenseActions({ incidentId: incident.id, limit: 100 });
      const sentActions = actions.filter((a) => a.status === "SENT");
      if (sentActions.length > 0) {
        setError(
          "Đang có lệnh phòng thủ đã gửi tới Agent chờ phản hồi (SENT). Vui lòng đợi Agent xác nhận xong trước khi đánh dấu đã giải quyết."
        );
        return;
      }

      const pendingActions = actions.filter((a) => a.status === "PENDING");
      if (pendingActions.length > 0) {
        await Promise.all(pendingActions.map((a) => cancelDefenseAction(a.id)));
      }

      const appliedBlocks = actions.filter(
        (a) => a.status === "APPLIED" && a.action_type === "BLOCK_IP_NFTABLES"
      );
      if (appliedBlocks.length > 0) {
        await Promise.all(appliedBlocks.map((a) => revertDefenseAction(a.id)));
      }

      const updated = await updateIncident(incident.id, {
        status: "RESOLVED",
      });
      setDetail((prev) => (prev ? { ...prev, ...updated } : null));
      onIncidentUpdated?.(updated);

      const details: string[] = [];
      if (pendingActions.length > 0) {
        details.push(`đã hủy ${pendingActions.length} lệnh chờ Agent tải`);
      }
      if (appliedBlocks.length > 0) {
        details.push(`đã tạo ${appliedBlocks.length} lệnh gỡ chặn nftables`);
      }
      onNotify?.({
        id: `incident-resolve-${incident.id}-${Date.now()}`,
        type: "recovery",
        title: "Đã đánh dấu giải quyết sự cố",
        message:
          details.length > 0
            ? `${incident.title}: ${details.join(", ")}.`
            : `${incident.title}: đã chuyển sang trạng thái Đã giải quyết.`,
        targetView: "incidents",
      });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Lỗi giải quyết sự cố");
    } finally {
      setResolving(false);
    }
  };

  const firstEvent = detail?.events?.[0];
  const handling = classifyIncidentHandling(
    incident,
    policies ?? [],
    firstEvent?.detector_name,
  );

  const defenseFailure =
    handling.mode === "auto"
      ? resolveIncidentDefenseFailure(incident, defenseActions)
      : null;

  const statusTone =
    incident.status === "RESOLVED"
      ? "ok"
      : incident.status === "MITIGATING"
        ? "info"
        : incident.status === "FALSE_POSITIVE"
          ? "unknown"
          : defenseFailure
            ? "crit"
            : "pending";

  const statusLabel =
    incident.status === "RESOLVED"
      ? "Đã giải quyết"
      : incident.status === "MITIGATING"
        ? "Đang kích hoạt"
        : incident.status === "DETECTED"
          ? handling.mode === "auto"
            ? defenseFailure === "DELIVERY_FAILED"
              ? "Tải lệnh bị lỗi"
              : defenseFailure === "EXECUTION_FAILED"
                ? "Kích hoạt bị lỗi"
                : "Đang chờ Agent tải lệnh"
            : "Đang diễn ra"
          : incident.status === "FALSE_POSITIVE"
            ? "Báo động giả"
            : incident.status;

  const severityTone =
    incident.severity === "CRITICAL"
      ? "crit"
      : incident.severity === "HIGH"
        ? "warn"
        : "medium";
  const incidentNode = nodes?.find(
    (n) => n.id === (incident.node_id || firstEvent?.node_id)
  );
  const targetedPorts =
    incident.targeted_ports ||
    (Array.isArray(firstEvent?.details?.targeted_ports)
      ? (firstEvent.details.targeted_ports as number[])
      : undefined);

  return (
    <Modal onClose={onClose} labelledBy={`${id}-title`} className="incident-modal">
      <div className="modal-header">
        <div>
          <span className="modal-eyebrow">
            <ShieldAlert size={15} /> Sự cố an ninh
            {incidentNode && (
              <span style={{ marginLeft: 6, fontWeight: 500 }}>
                · Máy chủ <strong>{incidentNode.hostname}</strong> ({incidentNode.ip_address})
              </span>
            )}
          </span>
          <h2 id={`${id}-title`}>{incident.title}</h2>
        </div>
        <button
          className="icon-button"
          aria-label="Đóng chi tiết sự cố"
          onClick={onClose}
          disabled={resolving}
        >
          <X size={18} />
        </button>
      </div>

      <div className="modal-body">
        {error && (
          <div className="form-error" role="alert">
            {error}
          </div>
        )}

        <div className="incident-meta-grid">
          <div className="meta-card meta-card-id">
            <div className="id-card-header">
              <span className="meta-label">Mã sự cố</span>
              <span className="id-card-time font-mono">
                {new Date(incident.started_at).toLocaleTimeString("vi-VN")} · {new Date(incident.started_at).toLocaleDateString("vi-VN")}
              </span>
            </div>
            <div className="id-row">
              <span className="meta-value font-mono">{incident.id}</span>
              <button
                type="button"
                className="btn-copy-id"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(incident.id);
                    setCopiedId(true);
                    setTimeout(() => setCopiedId(false), 1800);
                  } catch {
                    // clipboard fallback
                  }
                }}
                title="Sao chép mã sự cố"
              >
                {copiedId ? <Check size={12} /> : <Copy size={12} />}
                <span>{copiedId ? "Đã sao chép" : "Sao chép"}</span>
              </button>
            </div>
          </div>
          <div className="meta-card">
            <span className="meta-label">Mức độ</span>
            <span className={`severity-badge ${severityTone}`} style={{ width: "fit-content" }}>
              {severityLabel(incident.severity)}
            </span>
          </div>
          <div className="meta-card">
            <span className="meta-label">Trạng thái</span>
            <span className={`status-badge ${statusTone}`}>
              <i />
              {statusLabel}
            </span>
          </div>
          <div className="meta-card">
            <span className="meta-label">Cổng sự cố</span>
            <span className="meta-value font-mono" style={{ wordBreak: "break-all" }}>
              {formatPortRanges(targetedPorts)}
            </span>
          </div>
        </div>

        {incident.summary && (
          <div className="incident-summary-panel">
            <strong>Tóm tắt:</strong>
            <p>{incident.summary}</p>
          </div>
        )}

        <div className="incident-events-section">
          <div className="section-header">
            <h3>Sự kiện ({detail?.events?.length ?? incident.event_count})</h3>
            {loading && <span className="loading-indicator">Đang tải...</span>}
          </div>

          <div className="incident-events-list">
            {detail?.events && detail.events.length > 0 ? (
              detail.events.map((ev) => {
                const extra =
                  ev.details?.extra_context &&
                  typeof ev.details.extra_context === "object" &&
                  !Array.isArray(ev.details.extra_context)
                    ? (ev.details.extra_context as Record<string, unknown>)
                    : undefined;
                const procName = ev.details?.process_name ?? extra?.process_name;
                const procPid = ev.details?.pid ?? extra?.pid;
                const procCount = Number(ev.details?.process_count ?? extra?.process_count ?? 1);
                const mountPoint = ev.details?.mount_point ?? extra?.mount_point;
                const scannedPorts =
                  ev.details?.scanned_port_count ??
                  extra?.ports_scanned_count ??
                  (Array.isArray(ev.details?.targeted_ports)
                    ? ev.details.targeted_ports.length
                    : Array.isArray(ev.details?.destination_ports)
                      ? ev.details.destination_ports.length
                      : undefined);
                const rawPps = ev.details?.packet_rate_pps ?? extra?.packets_per_second;
                const rawBps = ev.details?.bytes_per_second ?? extra?.bytes_per_second;

                const hasResourceInfo = Boolean(
                  procName ||
                  procPid ||
                  ev.details?.current_value !== undefined ||
                  ev.details?.cpu_percent !== undefined
                );

                return (
                  <div key={ev.id} className="incident-event-item">
                    <div className="event-item-top">
                      <div className="event-top-left">
                        <span className="event-detector-tag">{ev.detector_name}</span>
                      </div>
                      <span className="event-time font-mono">
                        {new Date(ev.detected_at).toLocaleTimeString("vi-VN")}
                      </span>
                    </div>

                    <div className="event-item-body">
                      {ev.attacker_ip && (
                        <div className="event-highlight-row">
                          <div className="event-ip">
                            <Globe size={14} />
                            <span>IP nguồn: <strong className="font-mono">{ev.attacker_ip}</strong></span>
                          </div>

                          <div className="event-metrics-right">
                            {(ev.detector_name === "syn_flood_detector" ||
                              ev.details?.attack_type === "SYN_FLOOD" ||
                              (ev.details?.syn_count !== undefined && Number(ev.details.syn_count) > 0 && !ev.details?.attack_type)) ? (
                              (ev.details?.metric_ratio !== undefined || ev.details?.syn_count !== undefined) && (
                                <div className="event-metric-tag">
                                  <span>
                                    Tỷ lệ SYN/ACK:{" "}
                                    <strong className="font-mono">
                                      {ev.details?.metric_ratio !== undefined && ev.details?.metric_ratio !== null
                                        ? String(ev.details.metric_ratio)
                                        : (
                                            Number(ev.details?.syn_count || 0) /
                                            Math.max(Number(ev.details?.ack_count || 1), 1)
                                          ).toFixed(1)}
                                    </strong>
                                  </span>
                                </div>
                              )
                            ) : (ev.detector_name === "port_scan_detector" ||
                              ev.details?.attack_type === "PORT_SCAN" ||
                              incident.title.toLowerCase().includes("quét cổng")) ? (
                              scannedPorts !== undefined && (
                                <div className="event-metric-tag">
                                  <span>
                                    Số cổng quét:{" "}
                                    <strong className="font-mono">
                                      {String(scannedPorts)} cổng
                                    </strong>
                                  </span>
                                </div>
                              )
                            ) : (
                              <>
                                {rawPps !== undefined && rawPps !== null && (
                                  <div className="event-metric-tag">
                                    <span>
                                      Tốc độ:{" "}
                                      <strong className="font-mono">
                                        {typeof rawPps === "number"
                                          ? Math.round(rawPps).toLocaleString("vi-VN")
                                          : String(rawPps)}{" "}
                                        pps
                                      </strong>
                                    </span>
                                  </div>
                                )}
                                {(ev.details?.byte_rate_mbps !== undefined ||
                                  (rawBps !== undefined && rawBps !== null)) && (
                                  <div className="event-metric-tag">
                                    <span>
                                      Băng thông:{" "}
                                      <strong className="font-mono">
                                        {ev.details?.byte_rate_mbps !== undefined
                                          ? `${String(ev.details.byte_rate_mbps)} MB/s`
                                          : `${formatBytes(Number(rawBps))}/s`}
                                      </strong>
                                    </span>
                                  </div>
                                )}
                              </>
                            )}
                          </div>
                        </div>
                      )}

                      {hasResourceInfo && (
                        <div className="event-highlight-row resource-highlight">
                          {procName ? (
                            <div className="event-proc">
                              <Cpu size={14} />
                              <strong className="font-mono">{String(procName)}</strong>

                              {(Boolean(procPid) || procCount > 1) && (
                                <span className="text-muted font-mono">
                                  {`(${procPid ? `PID: ${String(procPid)}` : ""}${
                                    procPid && procCount > 1 ? ", " : ""
                                  }${procCount > 1 ? `${String(procCount)} workers` : ""})`}
                                </span>
                              )}

                              {(() => {
                                const isMemory = String(ev.details?.metric_name || "").includes("memory");
                                const procPct = isMemory
                                  ? (ev.details?.process_percent ??
                                    ev.details?.process_memory_percent ??
                                    extra?.process_memory_percent ??
                                    extra?.process_percent)
                                  : (ev.details?.process_percent ??
                                    ev.details?.process_cpu_percent ??
                                    extra?.process_cpu_percent ??
                                    extra?.process_percent);
                                const hostPct = ev.details?.current_value ?? ev.details?.cpu_percent;
                                if (procPct !== undefined && procPct !== null) {
                                  return (
                                    <span className="process-share-tag">
                                      ·{" "}
                                      <strong className="font-mono">
                                        {String(procPct)}%
                                        {hostPct !== undefined ? ` / ${String(hostPct)}%` : ""}{" "}
                                        {isMemory ? "RAM" : "CPU"}
                                      </strong>
                                    </span>
                                  );
                                }
                                if (hostPct !== undefined && hostPct !== null) {
                                  return (
                                    <span className="process-share-tag">
                                      ·{" "}
                                      <strong className="font-mono">
                                        {String(hostPct)}% {isMemory ? "RAM" : "CPU"}
                                      </strong>
                                    </span>
                                  );
                                }
                                return null;
                              })()}
                            </div>
                          ) : (
                            <div className="event-proc">
                              {String(ev.details?.metric_name || "").includes("disk") ? (
                                <HardDrive size={14} />
                              ) : (
                                <Activity size={14} />
                              )}
                              <span>
                                Mức đo {String(ev.details?.metric_name || "").includes("memory") ? "RAM" : String(ev.details?.metric_name || "").includes("disk") ? "Đĩa" : "CPU"}:{" "}
                                <strong className="font-mono">{String(ev.details?.current_value ?? ev.details?.cpu_percent)}%</strong>
                                {Boolean(mountPoint) && (
                                  <span className="text-muted font-mono" style={{ marginLeft: 6 }}>
                                    (phân vùng {String(mountPoint)})
                                  </span>
                                )}
                              </span>
                            </div>
                          )}
                        </div>
                      )}

                      <div className="event-details-text font-mono">
                        {JSON.stringify(ev.details, null, 2)}
                      </div>
                    </div>
                  </div>
                );
              })
            ) : (
              <div className="empty-subtext">
                {loading ? "Đang lấy danh sách sự kiện..." : "Không có sự kiện chi tiết nào."}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="modal-actions">
        <button
          type="button"
          className="btn btn-outline"
          onClick={onClose}
          disabled={resolving}
        >
          Đóng
        </button>
        {(incident.status === "DETECTED" || incident.status === "MITIGATING") && (
          <button
            type="button"
            className="btn btn-primary"
            onClick={handleResolve}
            disabled={resolving || loading}
          >
            <CheckCircle2 size={16} />
            {resolving ? "Đang cập nhật..." : "Đánh dấu đã giải quyết"}
          </button>
        )}
      </div>
    </Modal>
  );
}
