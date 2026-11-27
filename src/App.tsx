import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { DetailPanel } from "./components/DetailPanel.tsx";
import { RunSheet } from "./components/RunSheet.tsx";
import { Timeline } from "./components/Timeline.tsx";
import { TopBar } from "./components/TopBar.tsx";
import { buildRows, deploys, type GroupBy, groupRows, type OrderBy, summarize } from "./lib/derive.ts";
import { SnapshotContext } from "./lib/context.ts";
import { HOUR, makeScale, MINUTE, ms } from "./lib/time.ts";
import type { Snapshot } from "./model.ts";

const SNAPSHOT_URL = "/snapshot.json";
const REFRESH_URL = "/api/refresh";
const STREAM_URL = "/api/stream";
const FUTURE = 3 * HOUR;
/** On load the board shows this much history, so a second display needs no scrolling. */
const FIT_PAST = 7 * HOUR;
const FIT_FUTURE = 1.5 * HOUR;
const NOW_AT = FIT_PAST / (FIT_PAST + FIT_FUTURE);
const MIN_PX_PER_MIN = 0.3;
const MAX_PX_PER_MIN = 24;
/** Trackpad pinch arrives as ctrl+wheel with small deltas; this turns them into a smooth scale factor. */
const PINCH_SENSITIVITY = 0.012;

const gutterWidth = () => Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--gutter"));
const clampZoom = (z: number) => Math.min(MAX_PX_PER_MIN, Math.max(MIN_PX_PER_MIN, z));

interface OpenRun {
  pr: number;
  spanStart: string;
}

function Board({ snap, onRefresh }: { snap: Snapshot; onRefresh: () => Promise<void> }) {
  const now = ms(snap.generatedAt);
  const [pxPerMin, setPxPerMin] = useState<number | null>(null);
  const [group, setGroup] = useState<GroupBy>("stage");
  const [order, setOrder] = useState<OrderBy>("merge");
  const [selected, setSelected] = useState<number | null>(null);
  const [run, setRun] = useState<OpenRun | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const anchor = useRef<{ t: number; offset: number } | null>(null);

  const rows = useMemo(() => buildRows(snap, now), [snap, now]);
  const groups = useMemo(() => groupRows(rows, now, group, order), [rows, now, group, order]);
  const summary = useMemo(() => summarize(rows), [rows]);
  const deployMarks = useMemo(() => deploys(rows), [rows]);
  const ordered = useMemo(() => groups.flatMap((g) => (g.history ? [] : g.rows)), [groups]);
  const start = Math.floor(ms(snap.windowStart) / HOUR) * HOUR;

  // First paint: fit the last few hours and the next one into whatever width this display has.
  useLayoutEffect(() => {
    if (pxPerMin !== null || !scrollRef.current) return;
    const track = scrollRef.current.clientWidth - gutterWidth();
    setPxPerMin(clampZoom(track / ((FIT_PAST + FIT_FUTURE) / MINUTE)));
    anchor.current = { t: now, offset: track * NOW_AT };
  }, [pxPerMin, now]);

  const scale = useMemo(() => makeScale(start, now + FUTURE, pxPerMin ?? 1), [start, now, pxPerMin]);

  useLayoutEffect(() => {
    if (!anchor.current || !scrollRef.current || pxPerMin === null) return;
    scrollRef.current.scrollLeft = scale.x(anchor.current.t) - anchor.current.offset;
    anchor.current = null;
  }, [scale, pxPerMin]);

  const zoomAt = useCallback(
    (factor: number, clientX?: number) => {
      const el = scrollRef.current;
      if (!el || pxPerMin === null) return;
      const rect = el.getBoundingClientRect();
      const g = gutterWidth();
      const offset = (clientX ?? rect.left + g + (rect.width - g) / 2) - rect.left - g;
      const t = scale.start + ((el.scrollLeft + offset) / scale.pxPerMin) * MINUTE;
      anchor.current = { t, offset };
      setPxPerMin(clampZoom(pxPerMin * factor));
    },
    [pxPerMin, scale],
  );

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      zoomAt(Math.exp(-e.deltaY * PINCH_SENSITIVITY), e.clientX);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomAt]);

  const toNow = useCallback(() => {
    const el = scrollRef.current;
    if (el) el.scrollLeft = scale.x(now) - (el.clientWidth - gutterWidth()) * NOW_AT;
  }, [now, scale]);

  const jump = useCallback((pr: number | null) => {
    setSelected(pr);
    if (pr !== null) scrollRef.current?.querySelector(`[data-pr="${pr}"]`)?.scrollIntoView({ block: "nearest" });
  }, []);
  const toggle = useCallback((pr: number) => setSelected((cur) => (cur === pr ? null : pr)), []);
  const openRun = useCallback((pr: number, spanStart: string) => setRun({ pr, spanStart }), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || !ordered.length) return;
      const i = ordered.findIndex((r) => r.pr.number === selected);
      if (e.key === "j" || e.key === "ArrowDown") jump(ordered[Math.min(ordered.length - 1, i + 1)].pr.number);
      else if (e.key === "k" || e.key === "ArrowUp") jump(ordered[Math.max(0, i - 1)].pr.number);
      else if (e.key === "Escape") {
        if (run) setRun(null);
        else jump(null);
      } else if (e.key === "n") toNow();
      else if (e.key === "=" || e.key === "+") zoomAt(1.4);
      else if (e.key === "-") zoomAt(1 / 1.4);
      else if (e.key === "g") setGroup((g) => (g === "stage" ? "conversation" : "stage"));
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ordered, selected, run, jump, toNow, zoomAt]);

  const selectedRow = rows.find((r) => r.pr.number === selected);
  const runPr = run ? rows.find((r) => r.pr.number === run.pr)?.pr : undefined;
  const runSpan = runPr?.spans.find((s) => s.start === run?.spanStart);
  return (
    <SnapshotContext.Provider value={snap}>
      <TopBar
        summary={summary}
        now={now}
        group={group}
        order={order}
        onGroup={setGroup}
        onOrder={setOrder}
        onZoom={zoomAt}
        onNow={toNow}
        onJump={jump}
        onRefresh={onRefresh}
      />
      <Timeline
        groups={groups}
        deploys={deployMarks}
        scale={scale}
        now={now}
        selected={selected}
        showState={group !== "stage"}
        onSelect={toggle}
        onOpenRun={openRun}
        scrollRef={scrollRef}
      />
      {selectedRow && <DetailPanel row={selectedRow} snap={snap} now={now} onClose={() => jump(null)} onOpenRun={openRun} />}
      {runPr && runSpan && <RunSheet pr={runPr} span={runSpan} snap={snap} now={now} onClose={() => setRun(null)} />}
    </SnapshotContext.Provider>
  );
}

async function loadSnapshot(): Promise<Snapshot> {
  const r = await fetch(SNAPSHOT_URL, { cache: "no-store" });
  if (!r.ok) throw new Error(`snapshot request failed: ${r.status}`);
  return (await r.json()) as Snapshot;
}

export default function App() {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    loadSnapshot()
      .then(setSnap)
      .catch((e: unknown) => setError(String(e)));
  }, []);
  const refresh = useCallback(async () => {
    const r = await fetch(REFRESH_URL, { method: "POST" });
    if (!r.ok) throw new Error(`refresh failed: ${r.status}`);
    setSnap(await loadSnapshot());
  }, []);
  // The server announces every new snapshot; the board reloads it the moment it exists.
  useEffect(() => {
    const stream = new EventSource(STREAM_URL);
    stream.onmessage = () => {
      loadSnapshot()
        .then(setSnap)
        .catch((e: unknown) => setError(String(e)));
    };
    return () => stream.close();
  }, []);
  if (error) return <div className="boot tone-danger">{error}</div>;
  if (!snap) return <div className="boot">Loading</div>;
  return <Board snap={snap} onRefresh={refresh} />;
}
