import { useLayoutEffect, useRef } from "react";
import { ingressMs, travelMs, type Dispatch } from "../lbTraffic";

// One clock for both halves of the trip. SVG paths and dots use the same
// coordinates, even when the list of backends changes while a dot travels.
export function TrafficDot({ dot, midY, targetY }: {
  dot: Dispatch; midY: number; targetY?: number;
}) {
  const ref = useRef<SVGGElement>(null);
  const ingress = targetY === undefined;
  const label = dot.count > 1 ? String(dot.count) : "";
  useLayoutEffect(() => {
    const group = ref.current;
    if (!group || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const start = dot.start + (ingress ? 0 : ingressMs);
    const duration = ingress ? ingressMs : travelMs - ingressMs;
    const scale = group.ownerSVGElement?.getScreenCTM();
    const aspect = scale?.a ? scale.d / scale.a : 1;
    let frame: number;
    function draw(now: number) {
      if (!group) return;
      const t = (now - start) / duration;
      if (t >= 1) {
        group.setAttribute("visibility", "hidden");
        return;
      }
      if (t >= 0) {
        const s = 1 - t;
        const x = ingress ? 120 * t : 225 * s * s * t + 255 * s * t * t + 160 * t ** 3;
        const y = midY + ((targetY ?? midY) - midY) * t * t * (3 - 2 * t);
        group.setAttribute("transform", `translate(${x} ${y}) scale(${aspect} 1)`);
        group.setAttribute("visibility", "visible");
      }
      frame = requestAnimationFrame(draw);
    }
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [dot.start, ingress, midY, targetY]);

  return (
    <g ref={ref} visibility="hidden" className="lb-packet-dot">
      {label ? <>
        <rect x={-8 - label.length * 3.5} y="-11" width={16 + label.length * 7} height="22" rx="11" />
        <text textAnchor="middle" y="4">{label}</text>
      </> : <circle r="7" />}
    </g>
  );
}
