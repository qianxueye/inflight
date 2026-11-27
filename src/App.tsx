import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { DetailPanel } from "./components/DetailPanel.tsx";
import type { HoverState, OnHover } from "./components/hover.ts";
import { Timeline } from "./components/Timeline.tsx";
import { Tooltip } from "./components/Tooltip.tsx";
import { TopBar } from "./components/TopBar.tsx";
import { buildRows, summarize } from "./lib/derive.ts";
import { HOUR, makeScale, ms } from "./lib/time.ts";
import type { Snapshot } from "./model.ts";

const SNAPSHOT_URL = "/snapshot.json";
const ZOOM_LEVELS = [0.75, 1.5, 3, 6, 12];
const DEFAULT_ZOOM = 2;
const FUTURE = 3 * HOUR;
const NOW_AT = 0.68;

function Board({ snap }: { snap: Snapshot }) {
  const now = ms(snap.generatedAt);
  const [zoom, setZoom] = useState(DEFAULT_ZOOM);
  const [selected, setSelected] = useState<number | null>(null);
  const [hover, setHover] = useState<HoverState | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const anchor = useRef<{ t: number; offset: number } | null>(null);

  const groups = useMemo(() => buildRows(snap, now), [snap, now]);
  const summary = useMemo(() => summarize(groups), [groups]);
  const ordered = useMemo(() => [...groups.values()].flat(), [groups]);
  const start = Math.floor(ms(snap.windowStart) / HOUR) * HOUR;
  const scale = useMemo(() => makeScale(start, now + FUTURE, ZOOM_LEVELS[zoom]), [start, now, zoom]);
  const gutter = () => Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--gutter"));

  const scrollToTime = useCallback(
    (t: number, at: number) => {
      const el = scrollRef.current;
      if (!el) return;
      const track = el.clientWidth - gutter();
      el.scrollLeft = scale.x(t) - track * at;
    },
    [scale],
  );

  // Keep the moment under the pointer (or the middle) fixed while zooming.
  useLayoutEffect(() => {
    if (anchor.current) {
      const el = scrollRef.current!;
      el.scrollLeft = scale.x(anchor.current.t) - anchor.current.offset;
      anchor.current = null;
    }
  }, [scale]);

  const placed = useRef(false);
  useLayoutEffect(() => {
    if (placed.current) return;
    placed.current = true;
    scrollToTime(now, NOW_AT);
  }, [scrollToTime, now]);

  const zoomBy = useCallback(
    (dir: 1 | -1, pointerX?: number) => {
      const el = scrollRef.current;
      if (!el) return;
      const offset = (pointerX ?? el.clientWidth / 2 + gutter() / 2) - el.getBoundingClientRect().left - gutter();
      const t = scale.start + ((el.scrollLeft + offset) / scale.pxPerMin) * 60_000;
      anchor.current = { t, offset };
      setZoom((z) => Math.min(ZOOM_LEVELS.length - 1, Math.max(0, z + dir)));
    },
    [scale],
  );

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      e.preventDefault();
      zoomBy(e.deltaY < 0 ? 1 : -1, e.clientX);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomBy]);

  const select = useCallback((pr: number | null) => {
    setSelected(pr);
    if (pr === null) return;
    scrollRef.current?.querySelector(`[data-pr="${pr}"]`)?.scrollIntoView({ block: "nearest" });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const i = ordered.findIndex((r) => r.pr.number === selected);
      if (e.key === "j" || e.key === "ArrowDown") select(ordered[Math.min(ordered.length - 1, i + 1)].pr.number);
      else if (e.key === "k" || e.key === "ArrowUp") select(ordered[Math.max(0, i - 1)].pr.number);
      else if (e.key === "Escape") select(null);
      else if (e.key === "n") scrollToTime(now, NOW_AT);
      else if (e.key === "=" || e.key === "+") zoomBy(1);
      else if (e.key === "-") zoomBy(-1);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ordered, selected, select, scrollToTime, now, zoomBy]);

  const onHover: OnHover = useCallback((target, e) => {
    setHover(target && e ? { target, x: e.clientX, y: e.clientY } : null);
  }, []);

  const selectedRow = ordered.find((r) => r.pr.number === selected);
  return (
    <>
      <TopBar summary={summary} now={now} onZoom={zoomBy} onNow={() => scrollToTime(now, NOW_AT)} />
      <Timeline
        groups={groups}
        scale={scale}
        now={now}
        selected={selected}
        onSelect={select}
        onHover={onHover}
        scrollRef={scrollRef}
      />
      {selectedRow && <DetailPanel row={selectedRow} snap={snap} now={now} onClose={() => select(null)} onJump={select} />}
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
