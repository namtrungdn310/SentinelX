import { useState } from "react";
import type { ReactNode } from "react";
import type { Node } from "../types";
import { nodeLabel } from "../presentation";

type Total = [label: string, count: number, tone?: "crit" | "warn" | "ok"];

export function Totals({ values, known }: { values: Total[]; known: boolean }) {
  return <div className="ops-totals">{values.map(([label, count, tone]) =>
    <div className="sx-panel" key={label}>
      <span>{label}</span>
      <strong data-tone={known && count > 0 ? tone : undefined}>{known ? count : "—"}</strong>
    </div>
  )}</div>;
}

export function HostFilter({ nodes, value, change }: { nodes: Node[]; value: string; change: (v: string) => void }) {
  return <select aria-label="Lọc máy chủ" value={value} onChange={e => change(e.target.value)}>
    <option value="">Tất cả máy chủ</option>
    {nodes.map(n => <option key={n.id} value={n.id}>{nodeLabel(n)}</option>)}
  </select>;
}

export function Records<T>({ rows, headers, render, empty, label }: {
  rows: T[]; headers: string[]; render: (row: T) => ReactNode; empty: string; label: string;
}) {
  const [page, setPage] = useState(0);
  const pages = Math.ceil(rows.length / 25);
  const current = Math.min(page, Math.max(0, pages - 1));
  if (!rows.length) return <p className="ops-empty empty-state-card">{empty}</p>;
  return <>
    <div className="ops-scroll" role="region" aria-label={label} tabIndex={0}>
      <table aria-label={label}><thead><tr>{headers.map(name => <th key={name} scope="col">{name}</th>)}</tr></thead>
      <tbody>{rows.slice(current*25, current*25+25).map(render)}</tbody></table>
    </div>
    {pages > 1 && <div className="ops-tools">
      <span>{rows.length} kết quả · Trang {current + 1}/{pages}</span>
      <button className="btn btn-outline" disabled={!current} onClick={() => setPage(current-1)}>Trước</button>
      <button className="btn btn-outline" disabled={current+1 >= pages} onClick={() => setPage(current+1)}>Sau</button>
    </div>}
  </>;
}
