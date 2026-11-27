import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { DetailPanel } from "./components/DetailPanel.tsx";
import type { HoverState, OnHover } from "./components/hover.ts";
import { Timeline } from "./components/Timeline.tsx";
import { Tooltip } from "./components/Tooltip.tsx";
import { type GroupMode, TopBar } from "./components/TopBar.tsx";
import { buildRows, groupByAgent, groupByStatus, summarize } from "./lib/derive.ts";
import { HOUR, makeScale, MINUTE, ms } from "./lib/time.ts";
import type { Snapshot } from "./model.ts";

const SNAPSHOT_URL = "/snapshot.json";
const FUTURE = 3 * HOUR;
/** On load the board shows this much history, so a second display needs no scrolling. */
const FIT_PAST = 7 * HOUR;
const FIT_FUTURE = 1.25 * HOUR;
const NOW_AT = FIT_PAST / (FIT_PAST + FIT_FUTURE);
const MIN_PX_PER_MIN = 0.3;
const MAX_PX_PER_MIN = 24;
/** Trackpad pinch arrives as ctrl+wheel with small deltas; this turns them into a smooth scale factor. */
const PINCH_SENSITIVITY = 0.012;

const gutterWidth = () => Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--gutter"));
const clampZoom = (z: number) => Math.min(MAX_PX_PER_MIN, Math.max(MIN_PX_PER_MIN, z));

function Board({ snap }: { snap: Snapshot }) {
  const now = ms(snap.generatedAt);
  const [pxPerMin, setPxPerMin] = useState<number | null>(null);
  const [mode, setMode] = useState<GroupMode>("status");
  const [selected, setSelected] = useState<number | null>(null);
  const [hover, setHover] = useState<HoverState | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const anchor = useRef<{ t: number; offset: number } | null>(null);

  const rows = useMemo(() => buildRows(snap, now), [snap, now]);
  const groups = useMemo(() => (mode === "status" ? groupByStatus(rows) : groupByAgent(rows)), [rows, mode]);
  const summary = useMemo(() => summarize(rows), [rows]);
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
      const offset = (clientX ?? rect.left + gutterWidth() + (rect.width - gutterWidth()) / 2) - rect.left - gutterWidth();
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
    if (!el) return;
    el.scrollLeft = scale.x(now) - (el.clientWidth - gutterWidth()) * NOW_AT;
  }, [now, scale]);

  const jump = useCallback((pr: number | null) => {
    setSelected(pr);
    if (pr !== null) scrollRef.current?.querySelector(`[data-pr="${pr}"]`)?.scrollIntoView({ block: "nearest" });
  }, []);
  const toggle = useCallback((pr: number) => setSelected((cur) => (cur === pr ? null : pr)), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || !ordered.length) return;
      const i = ordered.findIndex((r) => r.pr.number === selected);
      if (e.key === "j" || e.key === "ArrowDown") jump(ordered[Math.min(ordered.length - 1, i + 1)].pr.number);
      else if (e.key === "k" || e.key === "ArrowUp") jump(ordered[Math.max(0, i - 1)].pr.number);
      else if (e.key === "Escape") jump(null);
      else if (e.key === "n") toNow();
      else if (e.key === "=" || e.key === "+") zoomAt(1.4);
      else if (e.key === "-") zoomAt(1 / 1.4);
      else if (e.key === "g") setMode((m) => (m === "status" ? "agent" : "status"));
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ordered, selected, jump, toNow, zoomAt]);

  const onHover: OnHover = useCallback((target, e) => {
    setHover(target && e ? { target, x: e.clientX, y: e.clientY } : null);
  }, []);

  const selectedRow = rows.find((r) => r.pr.number === selected);
  return (
    <>
      <TopBar summary={summary} now={now} mode={mode} onMode={setMode} onZoom={(f) => zoomAt(f)} onNow={toNow} onJump={jump} />
      <Timeline
        groups={groups}
        scale={scale}
        now={now}
        selected={selected}
        showAgent={mode === "status"}
        onSelect={toggle}
        onHover={onHover}
        scrollRef={scrollRef}
      />
      {selectedRow && <DetailPanel row={selectedRow} snap={snap} now={now} onClose={() => jump(null)} onJump={jump} />}
      {hover && <Tooltip hover={hover} now={now} medians={snap.medians} p90={snap.p90} />}
    </>
  );
}

export default function App() {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    fetch(SNAPSHOT_URL)
      .then((r) => {
        if (!r.ok) throw new Error(`snapshot request failed: ${r.status}`);
        return r.json() as Promise<Snapshot>;
      })
      .then(setSnap)
      .catch((e: unknown) => setError(String(e)));
  }, []);
  if (error) return <div className="boot tone-danger">{error}</div>;
  if (!snap) return <div className="boot">Loading</div>;
  return <Board snap={snap} />;
}
