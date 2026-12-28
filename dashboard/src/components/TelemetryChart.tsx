import { useEffect, useRef, useState } from "react";
import { staleMs } from "../overview";
import { mergeSamples, timeTicks } from "../telemetry";
import { nodeLabel, formatCpuUsage, formatMemoryUsage, formatPercent, getNodeHardware, validMetric } from "../presentation";
import { Activity, Server } from "lucide-react";
import type { MetricSample, Node } from "../types";

interface Props {
  selectedNode: Node | null;
  samples: MetricSample[];
  isLoading: boolean;
  error?: string | null;
  onRetry?: () => void;
}
const clock = (date: string) =>
  new Date(date).toLocaleTimeString("vi-VN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

export function TelemetryChart({
  selectedNode,
  samples,
  isLoading,
  error,
  onRetry,
}: Props) {
  const canvasRef = useRef<HTMLDivElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const [tooltipWidth, setTooltipWidth] = useState(260);
  const [width, setWidth] = useState(720);
  const [height, setHeight] = useState(260);
  const data = mergeSamples([], samples);
  const count = data.length;
  const showCanvas = Boolean(selectedNode && !isLoading && !error && count);
  useEffect(() => {
    const element = canvasRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      setWidth(Math.max(240, Math.round(entry.contentRect.width)));
      if (entry.contentRect.height > 100) {
        setHeight(Math.round(entry.contentRect.height));
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [showCanvas]);
  const [showCpu, setShowCpu] = useState(true);
  const [showMem, setShowMem] = useState(true);
  const [activeTime, setActiveTime] = useState<string | null>(null);
  const pad = { top: 16, right: 16, bottom: 36, left: 48 };
  const graphWidth = width - pad.left - pad.right;
  const graphHeight = Math.max(60, height - pad.top - pad.bottom);
  const firstTime = count ? Date.parse(data[0].observed_at) : 0;
  const duration =
    count > 1 ? Date.parse(data[count - 1].observed_at) - firstTime : 0;
  const x = (index: number) =>
    pad.left +
    (duration
      ? (Date.parse(data[index].observed_at) - firstTime) / duration
      : 0.5) *
      graphWidth;
  const y = (value: number) =>
    pad.top + (1 - Math.max(0, Math.min(100, value)) / 100) * graphHeight;
  // Keep the time axis continuous, but never interpolate across an outage.
  const gapBefore = data.map((sample, i) => i > 0 &&
    Date.parse(sample.observed_at) - Date.parse(data[i - 1].observed_at) > staleMs);
  const isolated = (i: number) => (i === 0 || gapBefore[i]) && (i === count - 1 || gapBefore[i + 1]);
  const path = (key: "cpu_percent" | "memory_percent") =>
    data.map((sample, i) => `${!i || gapBefore[i] ? "M" : "L"}${x(i)} ${y(sample[key])}`).join(" ");
  const hoverBounds = data.map((_, i) => {
    const left = !i ? pad.left : gapBefore[i] ? x(i) - 6 : (x(i - 1) + x(i)) / 2;
    const right = i === count - 1 ? width - pad.right :
      gapBefore[i + 1] ? x(i) + 6 : (x(i) + x(i + 1)) / 2;
    return { x: left, width: Math.max(1, right - left) };
  });
  const activeIndex = activeTime === null ? count - 1 : data.findIndex((sample) => sample.observed_at === activeTime);
  const hoverIndex = activeTime === null || activeIndex < 0 ? null : activeIndex;
  const setHoverIndex = (index: number | null) => setActiveTime(index === null ? null : data[index]?.observed_at ?? null);
  const active = data[activeIndex];
  const latest = data.at(-1);
  const cpu = latest?.cpu_percent;
  const memory = latest?.memory_percent;
  const latestAt = latest && new Date(latest.observed_at).toLocaleString("vi-VN", { hour12: false });
  const historical = selectedNode?.status !== "online" || !validMetric(selectedNode.latestCpu);
  const reading = historical ? "Mẫu đã ghi" : "Mẫu mới nhất";
  const tooltipVisible = hoverIndex !== null && Boolean(active);
  useEffect(() => {
    const element = tooltipRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setTooltipWidth(entry.borderBoxSize[0]?.inlineSize ?? entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, [tooltipVisible]);
  const tooltipLeft = hoverIndex === null ? 8 : Math.max(8, Math.min(width - tooltipWidth - 8,
    x(hoverIndex) + 14 + tooltipWidth <= width - 8 ? x(hoverIndex) + 14 : x(hoverIndex) - tooltipWidth - 14));

  return (
    <section className="chart-panel" aria-label="Biểu đồ tài nguyên">
      {latest && <div className="chart-panel-header">
        <span className="chart-reading-label">
          {reading}<time dateTime={latest.observed_at}>{latestAt}</time>
        </span>
        <div className="chart-legends">
          {(() => {
            const hw = selectedNode ? getNodeHardware(selectedNode) : null;
            return (
              <>
                <button
                  type="button"
                  className={`legend-pill ${showCpu ? "" : "series-hidden"}`}
                  aria-pressed={showCpu}
                  onClick={() => { if (showCpu) setShowMem(true); setShowCpu(!showCpu); }}
                >
                  <div className="legend-pill-header">
                    <span className="legend-color-dot cpu" />
                    <span>CPU</span>
                  </div>
                  <b>{formatPercent(cpu)}</b>
                  {hw?.cpuCores !== undefined && validMetric(cpu) && (
                    <span className="legend-capacity">({formatCpuUsage(cpu, hw.cpuCores)})</span>
                  )}
                </button>
                <button
                  type="button"
                  className={`legend-pill ${showMem ? "" : "series-hidden"}`}
                  aria-pressed={showMem}
                  onClick={() => { if (showMem) setShowCpu(true); setShowMem(!showMem); }}
                >
                  <div className="legend-pill-header">
                    <span className="legend-color-dot memory" />
                    <span>RAM</span>
                  </div>
                  <b>{formatPercent(memory)}</b>
                  {hw?.totalMemoryBytes !== undefined && validMetric(memory) && (
                    <span className="legend-capacity">({formatMemoryUsage(memory, hw.totalMemoryBytes)})</span>
                  )}
                </button>
              </>
            );
          })()}
        </div>
      </div>}
      {!selectedNode ? (
        <div className="panel-empty">
          <Server size={28} />
          <p>Chọn máy chủ trên bản đồ hoặc trong danh sách.</p>
        </div>
      ) : isLoading ? (
        <div className="chart-loading" role="status">
          <Activity size={20} />
          <span>Đang tải lịch sử tài nguyên…</span>
        </div>
      ) : error ? (
        <div className="panel-empty">
          <p role="alert">{error}</p>
          <button className="btn btn-outline" onClick={onRetry}>
            Thử lại
          </button>
        </div>
      ) : !count ? (
        <div className="panel-empty">
          <Activity size={28} />
          <strong>Chưa có mẫu dữ liệu</strong>
          <p>Biểu đồ sẽ xuất hiện khi Agent gửi dữ liệu.</p>
        </div>
      ) : (
        <div ref={canvasRef} className="chart-canvas-container">
          {hoverIndex !== null && active && (
            <div ref={tooltipRef} className="chart-tooltip-box" style={{ left: tooltipLeft }}>
              <time dateTime={active.observed_at}>{new Date(active.observed_at).toLocaleString("vi-VN", { hour12: false })}</time>
              {showCpu && <span>CPU <b>{formatPercent(active.cpu_percent)}</b></span>}
              {showMem && <span>RAM <b>{active.memory_percent.toFixed(1)}%</b></span>}
            </div>
          )}
          <svg
            className="telemetry-svg"
            viewBox={`0 0 ${width} ${height}`}
            style={{ width: "100%", height: "100%", display: "block" }}
            role="img"
            tabIndex={0}
            aria-label={`${count} mẫu tài nguyên của ${nodeLabel(selectedNode)}. ${reading} ${latestAt}. CPU ${formatPercent(cpu)}, RAM ${formatPercent(memory)}. Dùng phím mũi tên để xem từng mẫu.`}
            onMouseLeave={() => setHoverIndex(null)}
            onMouseMove={event => { if ((event.target as SVGElement).tagName !== "rect" && hoverIndex !== null) setHoverIndex(null); }}
            onKeyDown={(event) => {
              if (
                ["ArrowLeft", "ArrowRight", "Home", "End", "Escape"].includes(
                  event.key,
                )
              )
                event.preventDefault();
              if (event.key === "ArrowLeft")
                setHoverIndex(Math.max(0, (hoverIndex ?? count) - 1));
              if (event.key === "ArrowRight")
                setHoverIndex(Math.min(count - 1, (hoverIndex ?? -1) + 1));
              if (event.key === "Home") setHoverIndex(0);
              if (event.key === "End") setHoverIndex(count - 1);
              if (event.key === "Escape" && hoverIndex !== null) {
                event.stopPropagation();
                setHoverIndex(null);
              }
            }}
            onBlur={() => setHoverIndex(null)}
          >
            <title>CPU và RAM theo thời gian</title>
            {[0, 25, 50, 75, 100].map((value) => (
              <g key={value}>
                <line
                  x1={pad.left}
                  x2={width - pad.right}
                  y1={y(value)}
                  y2={y(value)}
                  stroke="var(--border-subtle)"
                  strokeDasharray="3 4"
                />
                <text
                  x={pad.left - 10}
                  y={y(value) + 4}
                  textAnchor="end"
                  className="chart-axis"
                >
                  {value}%
                </text>
              </g>
            ))}
            {showMem && (
              <>
                <path
                  d={path("memory_percent")}
                  fill="none"
                  stroke="var(--chart-memory)"
                  strokeWidth="2.5"
                  strokeDasharray="6 3"
                  strokeLinejoin="round"
                />
              </>
            )}
            {showCpu && (
              <>
                <path
                  d={path("cpu_percent")}
                  fill="none"
                  stroke="var(--chart-cpu)"
                  strokeWidth="2.5"
                  strokeLinejoin="round"
                />
              </>
            )}
            {timeTicks(firstTime, firstTime + duration, graphWidth).map((time, index, ticks) => (
              <text key={time} x={duration ? pad.left + (time - firstTime) / duration * graphWidth : x(0)}
                y={height - 12} className="chart-axis" textAnchor={ticks.length === 1 ? "middle" : index === 0 ? "start" : index === ticks.length - 1 ? "end" : "middle"}>
                {clock(new Date(time).toISOString())}
              </text>
            ))}
            {data.map((sample, index) => isolated(index) && (
              <g key={sample.observed_at}>
                {showCpu && <circle cx={x(index)} cy={y(sample.cpu_percent)} r={4} fill="var(--chart-cpu)" />}
                {showMem && <circle cx={x(index)} cy={y(sample.memory_percent)} r={4} fill="var(--chart-memory)" />}
              </g>
            ))}
            {data.map((sample, index) => (
              <rect
                key={sample.observed_at}
                {...hoverBounds[index]}
                y={pad.top}
                height={graphHeight}
                fill="transparent"
                onMouseEnter={() => setHoverIndex(index)}
                onClick={() => setHoverIndex(index)}
              />
            ))}
            {hoverIndex !== null && active && (
              <g pointerEvents="none">
                <line
                  x1={x(activeIndex)}
                  x2={x(activeIndex)}
                  y1={pad.top}
                  y2={y(0)}
                  stroke="var(--brand-indigo)"
                  strokeDasharray="3 3"
                />
                {showCpu && (
                  <circle
                    cx={x(activeIndex)}
                    cy={y(active.cpu_percent)}
                    r="4"
                    fill="var(--chart-cpu)"
                    stroke="white"
                    strokeWidth="2"
                  />
                )}
                {showMem && (
                  <circle
                    cx={x(activeIndex)}
                    cy={y(active.memory_percent)}
                    r="4"
                    fill="var(--chart-memory)"
                    stroke="white"
                    strokeWidth="2"
                  />
                )}
              </g>
            )}
          </svg>
          <span className="sr-only" role="status">
            {hoverIndex !== null && active ? `Đang xem ${new Date(active.observed_at).toLocaleString("vi-VN", { hour12: false })}.${showCpu ? ` CPU ${formatPercent(active.cpu_percent)}.` : ""}${showMem ? ` RAM ${formatPercent(active.memory_percent)}.` : ""}` : ""}
          </span>
        </div>
      )}
      {count > 0 && !error && (
        <div className="chart-foot">
          <span>{count} mẫu · CPU / RAM (%)</span>
          {gapBefore.includes(true) && <span>Khoảng trống là thời gian thiếu mẫu.</span>}
        </div>
      )}
    </section>
  );
}
