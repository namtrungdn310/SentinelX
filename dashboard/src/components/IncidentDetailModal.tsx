import { useClock } from "../useClock";
import { actionText, recoveryEvidence, decisionText, incidentStates, reaction, stamp } from "../protection";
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
import type { DefenseAction, Incident, IncidentDetail, Node } from "../types";
import {
  fetchIncidentDetail,
  updateIncident,
} from "../api";
import {
  nodeLabel,
  formatBytes,
  formatPortRanges,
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
  revision?: number;
  defenseActions?: DefenseAction[];
  initialDetail?: IncidentDetail | null;
}

export function IncidentDetailModal({
  incident: incoming,
  isOpen,
  onClose,
  onIncidentUpdated,
  onNotify,
  nodes,
  revision,
  defenseActions = [],
  initialDetail,
}: Props) {
  const now = useClock();
  const id = useId();
  const [detail, setDetail] = useState<IncidentDetail | null>(initialDetail ?? null);
  const [loading, setLoading] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const incidentId = incoming?.id;
  useEffect(() => {
    if (!incidentId || initialDetail) return;
    let isMounted = true;
    const timer = window.setTimeout(() => {
      setLoading(true);
      void fetchIncidentDetail(incidentId)
        .then((data) => {
          if (isMounted) { setDetail(data); setError(null); }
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
  }, [incidentId, initialDetail, revision]);

  const incident = detail ?? incoming;
  if (!isOpen || !incident) return null;
  const linked = defenseActions.filter(a => a.incident_id === incident.id);
  const blocked = linked.some(a => a.action_type === "BLOCK_IP_NFTABLES" &&
    ["PENDING","SENT","APPLIED"].includes(a.status));
  const handleResolve = async (status: "RESOLVED" | "FALSE_POSITIVE") => {
    if (!window.confirm(`Xác nhận chuyển “${incident.title}” sang “${incidentStates[status]}”?`)) return;
    setResolving(true);
    try {
      const updated = await updateIncident(incident.id, { status });
      onNotify?.({ id: incident.id, type: "recovery", title: incidentStates[status], message: incident.title });
      onIncidentUpdated?.(updated);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Không cập nhật được sự cố");
    } finally { setResolving(false); }
  };
  const firstEvent = detail?.events[0];
  const statusTone = incident.resolved_at ? "ok" : "warn";
  const statusLabel = incidentStates[incident.status];
  const timeline = [
    { at: incident.started_at, label: "Phát hiện sự cố" },
    ...(detail?.decisions ?? []).map(d => ({ at: d.created_at, label: decisionText(d) })),
    ...linked.flatMap(a => {
      const name = a.action_type === "RESTART_WORKLOAD" ? "Khởi động lại dịch vụ" :
        a.action_type === "CLEAR_APP_CACHE" ? "Dọn bộ nhớ đệm danh mục" :
        a.action_type === "UNBLOCK_IP_NFTABLES" ? "Gỡ chặn" :
        a.action_type === "ALERT_ONLY" ? "Cảnh báo" : a.action_type === "BLOCK_IP_NFTABLES" ? "Chặn IP" : "Khôi phục dịch vụ";
      const items = [{ at: a.created_at, label: "Tạo lệnh · " + name }];
      const evidence = recoveryEvidence(a);
      if (a.agent_ack_at) items.push({ at: a.agent_ack_at, label: "Agent · " +
        (a.action_type === "BLOCK_IP_NFTABLES" && ["APPLIED","REVERTED"].includes(a.status)
          ? "Đã chặn IP" : actionText(a, now)) + (evidence ? " · " + evidence : "") });
      if (a.effective_until && Date.parse(a.effective_until) <= now && a.status === "APPLIED")
        items.push({ at: a.effective_until, label: "Hết thời hạn chặn" });
      return items;
    }),
    ...(incident.resolved_at ? [{ at: incident.resolved_at, label: statusLabel }] : []),
  ].sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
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
            <ShieldAlert size={15} /> <span>Sự cố</span>
            {incidentNode && (
              <span className="incident-host">
                · Máy chủ <strong>{nodeLabel(incidentNode)}</strong> ({incidentNode.ip_address})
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
            <span className={`severity-badge ${severityTone}`}>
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
          {!!targetedPorts?.length && <div className="meta-card meta-card-ports">
            <span className="meta-label">Cổng sự cố</span>
            <span className="meta-value font-mono" style={{ wordBreak: "break-all" }}>
              {formatPortRanges(targetedPorts)}
            </span>
          </div>}
        </div>

        {incident.summary && (
          <div className="incident-summary-panel">
            <strong>Tóm tắt:</strong>
            <p>{incident.summary.replaceAll(
              "Đã khởi động lại dịch vụ demo và kiểm tra phản hồi",
              "Đã khởi động lại dịch vụ và kiểm tra phản hồi",
            )}</p>
          </div>
        )}

        <section className="ops-timeline">
          <h3>Phản ứng hệ thống</h3>
          <strong>{reaction(incident,linked,now)}</strong>
          {timeline.map((item,index)=><div key={index}><time>{stamp(item.at)}</time><span>{item.label}</span></div>)}
          {(detail?.event_count ?? 0) > 100 && <small>Hiển thị 100 sự kiện và tối đa 100 quyết định mới nhất.</small>}
        </section>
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
                        <span className="event-detector-tag">{ev.attacker_ip ? "Mạng" : "Tài nguyên"}</span>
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

                      <details><summary>Thông tin kỹ thuật</summary><pre className="event-details-text font-mono">{JSON.stringify({ detector: ev.detector_name, ...ev.details }, null, 2)}</pre></details>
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
        {["DETECTED","MITIGATING"].includes(incident.status) && (blocked ? <a className="btn btn-outline" href="#defense">Kiểm tra lệnh tại Tường lửa</a> : <>
          <button className="btn btn-outline" disabled={resolving || loading || !detail}
            onClick={()=>void handleResolve("FALSE_POSITIVE")}>Báo động giả</button>
          <button className="btn btn-primary" disabled={resolving || loading || !detail}
            onClick={()=>void handleResolve("RESOLVED")}><CheckCircle2 size={16}/>Đánh dấu đã giải quyết</button>
        </>)}
      </div>
    </Modal>
  );
}
