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
    for (const n of def.needs) if (!g.needs.includes(n)) g.needs.push(n);
  }
  const basesOf = new Map(groups.map((g) => [g.id, [...new Set([g.label, ...workflow.filter((d) => alias.get(d.id) === g).flatMap((d) => d.bases)])]]));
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

  // A finished run shows what ran; a live one also shows what is still to come, unless it never runs on this event.
  const visible = groups.filter((g) => g.jobs.length || (running && !g.gated));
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
    const ps = reduced.filter(([, b]) => b === id).map(([a]) => a);
    const d = ps.length ? Math.max(...ps.map(depth)) + 1 : 0;
    layer.set(id, d);
    return d;
  };
  visible.forEach((g) => depth(g.id));

  const nodes: FlowNode[] = visible.map((g) => {
    const starts = g.jobs.map((j) => ms(j.start));
    const ends = g.jobs.map((j) => (j.end ? ms(j.end) : null));
    const usuals = g.jobs.map((j) => jobMedians[j.name]).filter((u): u is number => u !== undefined);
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
      const ps = reduced.filter(([, b]) => b === n.id).map(([a]) => byId.get(a)!.order);
      return ps.length ? ps.reduce((x, y) => x + y, 0) / ps.length : 0;
    };
    inLayer.sort((a, b) => weight(a) - weight(b) || a.label.localeCompare(b.label)).forEach((n, i) => (n.order = i));
  }

  // The critical path: from the node that finished last (or is still running), walk back through the parent that ended last.
  const finishOf = (n: FlowNode) => (n.end ?? (n.start !== null ? now : -1));
  let cur = [...nodes].sort((a, b) => finishOf(b) - finishOf(a))[0];
  const criticalEdges = new Set<string>();
  while (cur && cur.start !== null) {
    cur.critical = true;
    const parents = reduced.filter(([, b]) => b === cur!.id).map(([a]) => byId.get(a)!).filter((p) => p.start !== null);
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
