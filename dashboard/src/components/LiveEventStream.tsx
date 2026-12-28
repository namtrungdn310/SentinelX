import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowUp, ArrowUpRight, Search, X } from "lucide-react";
import { fetchIncidentDetail, fetchJournal, type JournalCursor } from "../api";
import { nodeLabel } from "../presentation";
import type { Incident, Node, RealtimeMessage } from "../types";
import {
  categories, eventTone, eventToneLabel, filterEvents, journalDescription, journalEvents, journalKey,
  tones, type EventCategory,
} from "../events";
import "./journal.css";

interface Props {
  projectId: string;
  events: RealtimeMessage[];
  nodes: Node[];
  isConnected: boolean;
  onNode: (node: Node) => void;
  onIncident: (incident: Incident) => void;
}

const ranges = { all: "Mọi thời điểm", today: "Hôm nay", week: "7 ngày qua", month: "30 ngày qua" };
type Range = keyof typeof ranges;

function startDate(range: Range) {
  if (range === "all") return "";
  const day = new Date();
  day.setHours(0, 0, 0, 0);
  day.setDate(day.getDate() - ({ today: 0, week: 6, month: 29 }[range]));
  return day.toISOString();
}

const dateFormat = new Intl.DateTimeFormat("vi-VN", { day: "2-digit", month: "2-digit", year: "numeric" });
const timeFormat = new Intl.DateTimeFormat("vi-VN", {timeStyle: "medium", hour12: false});

export function LiveEventStream(props: Props) {
  const [node, setNode] = useState("");
  const [range, setRange] = useState<Range>("all");
  const [category, setCategory] = useState<EventCategory>("all");
  const [query, setQuery] = useState("");
  const since = startDate(range);
  const nodeId = props.nodes.some(n => n.id === node) ? node : "";
  const scope = [props.projectId, nodeId, since].join("/");
  const list = useRef<HTMLTableSectionElement>(null);
  const [reading, setReading] = useState(false);
  const resetPosition = () => {
    setReading(false);
    if (list.current) list.current.scrollTop = 0;
  };
  const clear = () => {
    setNode(""); setRange("all"); setCategory("all"); setQuery("");
    resetPosition();
  };
  const filtered = Boolean(nodeId || range !== "all" || category !== "all" || query);
  return (
    <section className="journal" aria-label="Nhật ký sự kiện">
      <div className="journal-controls">
        <div className="journal-tools">
          <label className="journal-search">
            <Search size={16} aria-hidden="true" />
            <input type="search" id="journal-search" placeholder="Tìm sự kiện, máy chủ hoặc IP…"
              aria-label="Tìm sự kiện, máy chủ hoặc IP" value={query}
              onChange={e => { setQuery(e.target.value); resetPosition(); }} />
          </label>
          <select aria-label="Lọc theo máy chủ" value={nodeId}
            onChange={e => { setNode(e.target.value); resetPosition(); }}>
            <option value="">Tất cả máy chủ</option>
            {props.nodes.map(n => <option key={n.id} value={n.id}>{nodeLabel(n)}</option>)}
          </select>
          <select aria-label="Khoảng thời gian" value={range}
            onChange={e => { setRange(e.target.value as Range); resetPosition(); }}>
            {Object.entries(ranges).map(([value,label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
        <div className="journal-filters">
          <div role="group" aria-label="Nhóm sự kiện">
            {Object.entries(categories).map(([value,label]) =>
              <button type="button" key={value} aria-pressed={category === value}
                onClick={() => { setCategory(value as EventCategory); resetPosition(); }}>{label}</button>)}
          </div>
          {filtered && <button className="journal-link" onClick={clear}><X size={14}/>Xóa bộ lọc</button>}
        </div>
      </div>
      <JournalList key={scope} {...props} nodeId={nodeId} since={since} category={category}
        query={query} list={list} reading={reading} setReading={setReading}
        resume={resetPosition} />
    </section>
  );
}

type ListProps = Props & {
  nodeId: string; since: string; category: EventCategory; query: string;
  list: React.RefObject<HTMLTableSectionElement | null>; reading: boolean;
  setReading: (value: boolean) => void; resume: () => void;
};

function JournalList({
  projectId, nodeId, since, category, query, nodes, events, isConnected,
  onNode, onIncident, list, reading, setReading, resume,
}: ListProps) {
  const [history, setHistory] = useState<RealtimeMessage[]>([]);
  const [cursor, setCursor] = useState<JournalCursor | null>(null);
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(false);
  const [failure, setFailure] = useState<"head" | "more" | null>(null);
  const [detailError, setDetailError] = useState(false);
  const [opening, setOpening] = useState("");
  const [retry, setRetry] = useState(0);
  const active = useRef(true);
  const paging = useRef<AbortController | null>(null);
  const head = useRef<RealtimeMessage | null>(null);
  const names = useMemo(() => new Map(nodes.map(n => [n.id, n])), [nodes]);
  const live = useMemo(() => events.filter(e => {
    const id = e.data.node_id;
    if (since && Date.parse(e.timestamp) < Date.parse(since)) return false;
    if (e.data.project_id && e.data.project_id !== projectId) return false;
    return nodeId ? id === nodeId : id ? names.has(id) : e.data.project_id === projectId;
  }), [events, names, nodeId, projectId, since]);
  const newest = live[0] && journalKey(live[0]);
  const lastLive = useRef(newest);

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; paging.current?.abort(); };
  }, []);

  // Refresh the head separately so a live update never resets the older-page cursor.
  useEffect(() => {
    const controller = new AbortController();
    let busy = false;
    const refresh = async () => {
      if (busy || document.hidden) return;
      busy = true;
      try {
        let page = await fetchJournal(projectId, nodeId, since, null, controller.signal);
        const previous = head.current;
        const batch = [...page.items];
        // A long disconnect can span multiple pages. Fetch up to the last known record
        // without moving the independent cursor at the bottom of the journal.
        while (previous && page.next_cursor &&
          Date.parse(page.next_cursor.at) >= Date.parse(previous.timestamp) &&
          !page.items.some(item => item.data.record_id === previous.data.record_id)) {
          if (controller.signal.aborted) return;
          page = await fetchJournal(projectId, nodeId, since, page.next_cursor, controller.signal);
          batch.push(...page.items);
        }
        if (controller.signal.aborted) return;
        if (!previous) setCursor(page.next_cursor);
        head.current = batch[0] ?? previous;
        setHistory(prev => journalEvents(batch, prev));
        setFailure(prev => prev === "head" ? null : prev);
      } catch {
        if (!controller.signal.aborted) setFailure("head");
      } finally {
        busy = false;
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, isConnected ? 60000 : 5000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [projectId, nodeId, since, retry, isConnected]);

  // A detection may already have been linked to an incident by the time the WS batch arrives.
  useEffect(() => {
    if (!newest || newest === lastLive.current) return;
    const timer = window.setTimeout(() => {
      lastLive.current = newest;
      setRetry(v => v + 1);
    }, 800);
    return () => window.clearTimeout(timer);
  }, [newest]);

  const [snapshot, setSnapshot] = useState<RealtimeMessage[] | null>(null);
  const loadMore = useCallback(async () => {
    if (!cursor || paging.current) return;
    const controller = new AbortController();
    paging.current = controller;
    setMore(true);
    try {
      const page = await fetchJournal(projectId, nodeId, since, cursor, controller.signal);
      if (controller.signal.aborted) return;
      setHistory(prev => journalEvents(prev, page.items));
      setSnapshot(prev => prev ? journalEvents(prev, page.items) : null);
      setCursor(page.next_cursor);
      setFailure(prev => prev === "more" ? null : prev);
    } catch {
      if (!controller.signal.aborted) setFailure("more");
    } finally {
      paging.current = null;
      if (!controller.signal.aborted) setMore(false);
    }
  }, [cursor, projectId, nodeId, since]);
  const openIncident = async (id: string) => {
    setOpening(id);
    setDetailError(false);
    try {
      const detail = await fetchIncidentDetail(id);
      if (!active.current) return;
      if (detail.project_id !== projectId) throw new Error();
      onIncident(detail);
    } catch {
      if (active.current) setDetailError(true);
    } finally {
      if (active.current) setOpening("");
    }
  };

  const all = useMemo(() => journalEvents(history, live), [history, live]);
  if (reading && snapshot === null && !loading) setSnapshot(all);
  if (!reading && snapshot !== null) setSnapshot(null);
  const source = reading && snapshot ? snapshot : all;
  const visible = filterEvents(source, nodes, category, query);
  // Look past a sparse first page without downloading an entire project's history.
  const search = query.trim() || category !== "all";
  const scan = useRef({ filter: "", pages: 0 });
  useEffect(() => {
    const filter = JSON.stringify([category, query.trim()]);
    if (scan.current.filter !== filter) scan.current = { filter, pages: 0 };
    if (!search || visible.length >= 10 || !cursor || more || failure || scan.current.pages >= 4) return;
    const timer = window.setTimeout(() => {
      scan.current.pages++;
      void loadMore();
    }, 300);
    return () => window.clearTimeout(timer);
  }, [category, query, search, visible.length, cursor, more, failure, loadMore]);
  const seen = new Set(source.map(journalKey));
  const pending = reading ? filterEvents(all.filter(e => !seen.has(journalKey(e))), nodes, category, query).length : 0;
  const state = isConnected ? "Trực tiếp" : "Mất kết nối trực tiếp · Đang thử lại";

  return <>
    <div className="journal-state">
      <span className={!isConnected ? "waiting" : ""} role="status">
        <i aria-hidden="true"/>{state}
      </span>
      {pending > 0 && <button className="journal-new" onClick={resume}><ArrowUp size={14}/>{pending} sự kiện mới</button>}
      <span>{visible.length} sự kiện</span>
    </div>
    {failure && <div className="journal-error" role="alert">
      {failure === "more" ? "Chưa tải được các sự kiện cũ hơn." : "Chưa đồng bộ được lịch sử. Dữ liệu có thể chưa đầy đủ."}
      <button className="journal-link" onClick={() => failure === "more" ? void loadMore() : setRetry(v => v+1)}>Thử lại</button>
    </div>}
    {detailError && <div role="alert" className="journal-error">Không mở được sự cố. Sự cố có thể đã bị xóa.</div>}
    <table aria-label="Lịch sử sự kiện">
      <thead><tr>
        <th scope="col">Thời gian</th>
        <th scope="col">Mức độ</th>
        <th scope="col">Máy chủ</th>
        <th scope="col">Nội dung</th>
      </tr></thead>
      <tbody className="journal-scroll" ref={list} tabIndex={0} aria-label="Danh sách sự kiện"
        onScroll={e => setReading(e.currentTarget.scrollTop > 2)}>
        {visible.map((item,index) => {
          const date = new Date(item.timestamp);
          const day = dateFormat.format(date);
          const first = !index || day !== dateFormat.format(new Date(visible[index-1].timestamp));
          const node = names.get(item.data.node_id ?? "");
          const tone = eventTone(item);
          const incidentId = String((item.event.startsWith("incident_") ? item.data.id : item.data.incident_id) ?? "");
          const text = journalDescription(item);
          return <JournalRow key={journalKey(item)} day={first ? day : ""} date={date}
            node={node} tone={tone} label={eventToneLabel(item)} text={text} onNode={onNode} incidentId={incidentId}
            opening={opening} openIncident={openIncident} />;
        })}
        {!visible.length && !failure && <tr><td colSpan={4} className="journal-empty">
          {loading || more ? "Đang tải nhật ký…" : query.trim() || category !== "all"
            ? "Không có sự kiện phù hợp trong các bản ghi đã tải."
            : "Chưa có sự kiện trong phạm vi đã chọn."}
        </td></tr>}
        {cursor && failure !== "more" && <tr><td colSpan={4} className="journal-more">
          <button type="button" className="journal-link" disabled={more}
            onClick={() => void loadMore()}>{more ? "Đang tải…" : search ? "Tìm trong các sự kiện cũ hơn" : "Xem thêm sự kiện"}</button>
        </td></tr>}
      </tbody>
    </table>
  </>;
}

function JournalRow({day, date, node, tone, label, text, onNode, incidentId, opening, openIncident}: {
  day: string; date: Date; node?: Node; tone: keyof typeof tones; label: string; text: string;
  onNode: (node: Node) => void; incidentId: string; opening: string; openIncident: (id: string) => Promise<void>;
}) {
  return <>
    {day && <tr className="journal-date"><th colSpan={4}>{day}</th></tr>}
    <tr className="journal-row">
      <td><time dateTime={date.toISOString()} title={date.toLocaleString("vi-VN")}>{timeFormat.format(date)}</time></td>
      <td><span className={`journal-tone ${tone}`}>{label}</span></td>
      <td>{node ? <button className="journal-link host" onClick={() => onNode(node)}
        title={node.ip_address}>{nodeLabel(node)}</button> : "Controller"}</td>
      <td>{incidentId ? <button type="button" className="journal-link incident" disabled={!!opening}
        onClick={() => void openIncident(incidentId)}>{text}<ArrowUpRight size={14} aria-hidden="true" />
        {opening === incidentId && " Đang mở…"}</button> : text}</td>
    </tr>
  </>;
}
