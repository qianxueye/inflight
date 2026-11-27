import type { Lane, Outcome, Span, WorkflowJob } from "../model.ts";
import { ms } from "./time.ts";

export type NodeStatus = Outcome | "pending";

export interface FlowNode {
  id: string;
  label: string;
  status: NodeStatus;
  jobs: Lane[];
  failed: Lane[];
  start: number | null;
  end: number | null;
  /** Median seconds of the slowest job in this node across recent green runs. */
  usual: number | null;
  layer: number;
  order: number;
  critical: boolean;
}

export interface FlowEdge {
  from: string;
  to: string;
  critical: boolean;
}

export interface Flow {
  nodes: FlowNode[];
  edges: FlowEdge[];
  layers: number;
  /** The job the run is waiting on right now, or the one that took longest. */
  holdingUp: FlowNode | null;
  ran: number;
  total: number;
}

/** How well a run's job name belongs to a declared job: exact, reusable-workflow child, then matrix leg. */
function matchScore(name: string, bases: string[]): number {
  let best = 0;
  for (const base of bases) {
    if (name === base) return 100;
    if (name.startsWith(`${base} / `)) best = Math.max(best, 96);
    else if (name.startsWith(`${base} (`)) best = Math.max(best, 88);
  }
  return best;
}

function rollup(jobs: Lane[]): NodeStatus {
  const has = (o: Outcome) => jobs.some((j) => j.outcome === o);
  if (!jobs.length) return "pending";
  if (has("failure")) return "failure";
  if (has("running")) return "running";
  if (has("queued")) return "queued";
  if (jobs.every((j) => j.outcome === "cancelled")) return "cancelled";
  return "success";
}

interface Group {
  id: string;
  label: string;
  needs: string[];
  gated: boolean;
  jobs: Lane[];
}

/** Drop edge a→c whenever c is already reachable from a through another edge; it says nothing new. */
function reduce(edges: Array<[string, string]>): Array<[string, string]> {
  const out = new Map<string, Set<string>>();
  for (const [a, b] of edges) out.set(a, (out.get(a) ?? new Set()).add(b));
  const reachable = (from: string, to: string, skip: string): boolean => {
    const stack = [...(out.get(from) ?? [])].filter((n) => n !== skip);
    const seen = new Set<string>();
    while (stack.length) {
      const n = stack.pop()!;
      if (n === to) return true;
      if (seen.has(n)) continue;
      seen.add(n);
      stack.push(...(out.get(n) ?? []));
    }
    return false;
  };
  return edges.filter(([a, b]) => !reachable(a, b, b));
}

export function buildFlow(span: Span, workflow: WorkflowJob[], jobMedians: Record<string, number>, now: number): Flow {
  const running = span.end === null;
  const groups: Group[] = [];
  const alias = new Map<string, Group>();
  for (const def of workflow) {
    let g = groups.find((x) => x.label === def.label);
    if (!g) {
      g = { id: def.id, label: def.label, needs: [], gated: def.gated, jobs: [] };
      groups.push(g);
    }
    alias.set(def.id, g);
    g.needs = [...new Set([...g.needs, ...def.needs])];
  }
  const basesOf = new Map(groups.map((g) => [g.id, [...new Set([g.label, ...workflow.flatMap((d) => (alias.get(d.id) === g ? d.bases : []))])]]));
  for (const lane of span.lanes ?? []) {
    let best: Group | null = null;
    let score = 0;
    for (const g of groups) {
      const s = matchScore(lane.name, basesOf.get(g.id)!);
      if (s > score) [best, score] = [g, s];
    }
    if (best) best.jobs.push(lane);
    else groups.push({ id: `job:${lane.name}`, label: lane.name, needs: [], gated: false, jobs: [lane] });
  }

  // A finished run shows what ran; a live one also shows what is still to come, unless it never runs on this event
  // or the run already skipped it.
  const skipped = span.skipped ?? [];
  const wasSkipped = (g: Group) => skipped.some((name) => matchScore(name, basesOf.get(g.id) ?? [g.label]) > 0);
  // A job that never ran at this stage in the window (deploys in the merge queue) is not coming either.
  const ranHere = (g: Group) =>
    Object.keys(jobMedians).some((key) => key.startsWith(`${span.kind}:`) && matchScore(key.slice(span.kind.length + 1), basesOf.get(g.id) ?? [g.label]) > 0);
  const visible = groups.filter((g) => g.jobs.length || (running && !g.gated && !wasSkipped(g) && ranHere(g)));
  const ids = new Set(visible.map((g) => g.id));
  const parentsOf = (g: Group, seen = new Set<string>()): string[] =>
    g.needs.flatMap((n) => {
      const target = alias.get(n);
      if (!target || seen.has(target.id)) return [];
      seen.add(target.id);
      return ids.has(target.id) ? [target.id] : parentsOf(target, seen);
    });
  const raw: Array<[string, string]> = visible.flatMap((g) => [...new Set(parentsOf(g))].map((p): [string, string] => [p, g.id]));
  const reduced = reduce(raw);

  const layer = new Map<string, number>();
  const depth = (id: string): number => {
    if (layer.has(id)) return layer.get(id)!;
    const ps = reduced.flatMap(([a, b]) => (b === id ? [a] : []));
    const d = ps.length ? Math.max(...ps.map(depth)) + 1 : 0;
    layer.set(id, d);
    return d;
  };
  visible.forEach((g) => depth(g.id));

  const nodes: FlowNode[] = visible.map((g) => {
    const starts = g.jobs.map((j) => ms(j.start));
    const ends = g.jobs.map((j) => (j.end ? ms(j.end) : null));
    const usuals = g.jobs.map((j) => jobMedians[`${span.kind}:${j.name}`]).filter((u): u is number => u !== undefined);
    // A job that has not started has no name of its own yet: take the slowest leg this group usually runs.
    if (!usuals.length)
      for (const [key, secs] of Object.entries(jobMedians))
        if (key.startsWith(`${span.kind}:`) && matchScore(key.slice(span.kind.length + 1), basesOf.get(g.id) ?? [g.label]) > 0) usuals.push(secs);
    return {
      id: g.id,
      label: g.label,
      status: rollup(g.jobs),
      jobs: g.jobs,
      failed: g.jobs.filter((j) => j.outcome === "failure"),
      start: starts.length ? Math.min(...starts) : null,
      end: ends.length && ends.every((e) => e !== null) ? Math.max(...(ends as number[])) : null,
      usual: usuals.length ? Math.max(...usuals) : null,
      layer: layer.get(g.id)!,
      order: 0,
      critical: false,
    };
  });
  const byId = new Map(nodes.map((n) => [n.id, n]));

  // Order each layer by where its parents sit, so edges run as straight as they can.
  const layers = Math.max(0, ...nodes.map((n) => n.layer)) + 1;
  for (let l = 0; l < layers; l++) {
    const inLayer = nodes.filter((n) => n.layer === l);
    const weight = (n: FlowNode) => {
      const ps = reduced.flatMap(([a, b]) => (b === n.id ? [byId.get(a)!.order] : []));
      return ps.length ? ps.reduce((x, y) => x + y, 0) / ps.length : 0;
    };
    inLayer.sort((a, b) => weight(a) - weight(b) || a.label.localeCompare(b.label)).forEach((n, i) => (n.order = i));
  }

  // The critical path: from the node that finished last (or is still running), walk back through the parent that ended last.
  const finishOf = (n: FlowNode) => (n.end ?? (n.start !== null ? now : -1));
  let cur = nodes.toSorted((a, b) => finishOf(b) - finishOf(a))[0];
  const criticalEdges = new Set<string>();
  while (cur && cur.start !== null) {
    cur.critical = true;
    const parents = reduced.flatMap(([a, b]) => {
      const p = b === cur!.id ? byId.get(a)! : null;
      return p && p.start !== null ? [p] : [];
    });
    const prev = parents.sort((a, b) => finishOf(b) - finishOf(a))[0];
    if (!prev) break;
    criticalEdges.add(`${prev.id}>${cur.id}`);
    cur = prev;
  }

  const live = nodes.filter((n) => n.status === "running" || n.status === "queued");
  const holdingUp = live.length
    ? live.sort((a, b) => (a.start ?? now) - (b.start ?? now))[0]
    : [...nodes].filter((n) => n.start !== null).sort((a, b) => finishOf(b) - (b.start ?? 0) - (finishOf(a) - (a.start ?? 0)))[0] ?? null;

  return {
    nodes,
    edges: reduced.map(([from, to]) => ({ from, to, critical: criticalEdges.has(`${from}>${to}`) })),
    layers,
    holdingUp,
    ran: nodes.filter((n) => n.jobs.length).length,
    total: nodes.length,
  };
}

/** Where a run stands, counted in the groups ci.yml declares rather than raw jobs. */
export interface Progress {
  categories: Category[];
  done: number;
  running: number;
  left: number;
  failed: number;
  total: number;
  runningNames: string[];
  leftNames: string[];
  failedNames: string[];
}

export function progressOf(flow: Flow): Progress {
  const by = (s: NodeStatus[]) => {
    const wanted = new Set(s);
    return flow.nodes.filter((n) => wanted.has(n.status));
  };
  const running = by(["running", "queued"]);
  const left = by(["pending"]);
  const failed = by(["failure"]);
  return {
    categories: categories(flow),
    done: by(["success", "cancelled"]).length,
    running: running.length,
    left: left.length,
    failed: failed.length,
    total: flow.nodes.length,
    runningNames: running.map((n) => n.label),
    leftNames: left.map((n) => n.label),
    failedNames: failed.map((n) => n.label),
  };
}

/** Typical length of a job nobody has timed yet: short, so an unknown job never inflates an estimate. */
const UNKNOWN_JOB_MS = 60_000;
/** A job already past its usual length is assumed to need at least this much more. */
const OVERRUN_MARGIN_MS = 60_000;

export interface Estimate {
  end: number;
  /** Jobs running longer than they usually take; the estimate behind them is a floor, not a promise. */
  overrunning: string[];
}

/** Expected end of a run: finished jobs are fixed, running ones take their usual time, the rest start when every parent ends. */
export function estimateEnd(flow: Flow, now: number): Estimate {
  const finish = new Map<string, number>();
  const overrunning: string[] = [];
  const parents = (id: string) => flow.edges.flatMap((e) => (e.to === id ? [e.from] : []));
  const ordered = flow.nodes.toSorted((a, b) => a.layer - b.layer);
  for (const n of ordered) {
    const usual = n.usual !== null ? n.usual * 1000 : UNKNOWN_JOB_MS;
    if (n.end !== null) finish.set(n.id, n.end);
    else if (n.start !== null) {
      const expected = n.start + usual;
      if (expected < now) overrunning.push(n.label);
      finish.set(n.id, Math.max(expected, now + (expected < now ? OVERRUN_MARGIN_MS : 0)));
    } else {
      const ready = Math.max(now, ...parents(n.id).map((p) => finish.get(p) ?? now));
      finish.set(n.id, ready + usual);
    }
  }
  return { end: Math.max(now, ...finish.values()), overrunning };
}

export interface Category {
  name: string;
  done: number;
  running: number;
  left: number;
  failed: number;
  total: number;
  jobs: Array<{ label: string; status: NodeStatus }>;
  /** Earliest layer any of its jobs sits in, so categories read in the order the run reaches them. */
  layer: number;
}

/** Words that name what a CI job does; a job's category is the first of these in its name, else its first word. */
const KINDS = ["lint", "test", "e2e", "build", "image", "scan", "audit", "mutation", "coverage", "deploy", "gate"];
const SETUP = ["select", "detect", "probe", "watchdog", "cache", "runner", "unwedge"];

function categoryOf(label: string): string {
  const words = label.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  if (words.some((w) => SETUP.includes(w))) return "setup";
  return words.find((w) => KINDS.includes(w)) ?? words[0] ?? "other";
}

/** The run grouped into kinds of work, derived from the job names ci.yml declares. */
export function categories(flow: Flow): Category[] {
  const by = new Map<string, Category>();
  for (const n of flow.nodes) {
    const name = categoryOf(n.label);
    const c = by.get(name) ?? { name, done: 0, running: 0, left: 0, failed: 0, total: 0, jobs: [], layer: n.layer };
    c.total += 1;
    c.layer = Math.min(c.layer, n.layer);
    c.jobs.push({ label: n.label, status: n.status });
    if (n.status === "failure") c.failed += 1;
    else if (n.status === "running" || n.status === "queued") c.running += 1;
    else if (n.status === "pending") c.left += 1;
    else c.done += 1;
    by.set(name, c);
  }
  return [...by.values()].sort((a, b) => a.layer - b.layer || a.name.localeCompare(b.name));
}
