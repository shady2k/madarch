import type { AiContextWindow } from "@madarch/contract-ai";
import type * as F from "@madarch/contract-fill";
import type { RunState } from "./executor.ts";

export const CONTEXT_WARN_RATIO = 0.7;
export const CONTEXT_STOP_RATIO = 0.8;
export const DEFAULT_CONTINUOUS_TIMEOUT_MS = 15 * 60 * 1000;
export const DEFAULT_CONTINUOUS_MAX_TURNS = 100;

const HANDOFF_FACT_TYPE = "fill.handoff";

export type RotationInput = {
  readonly contextWindow?: AiContextWindow | undefined;
  readonly elapsedMs: number;
  readonly timeoutMs: number;
  readonly turnsUsed: number;
  readonly maxTurns: number;
  readonly tokenBudgetExceeded: boolean;
  readonly hasHandoffNote: boolean;
  readonly isPartial: boolean;
  readonly hasRemaining: boolean;
};

export type RotationDecision = {
  readonly contextRatio?: number;
  readonly warn70: boolean;
  readonly stopReason?: F.FillHandoffReason;
  readonly rotate: boolean;
};

function pickStopReason(input: RotationInput, contextRatio: number | undefined) {
  const rules: readonly (readonly [boolean, F.FillHandoffReason])[] = [
    [contextRatio !== undefined && contextRatio >= CONTEXT_STOP_RATIO, "context_limit_80"],
    [input.tokenBudgetExceeded, "token_budget_exceeded"],
    [input.elapsedMs >= input.timeoutMs, "timeout"],
    [input.turnsUsed >= input.maxTurns, "max_turns"],
    [input.hasHandoffNote && input.hasRemaining, "continue"],
    [input.isPartial && input.hasRemaining, "partial"],
  ];
  return rules.find(([hit]) => hit)?.[1];
}

export function evaluateSessionRotation(input: RotationInput): RotationDecision {
  const contextRatio =
    input.contextWindow && input.contextWindow.size > 0
      ? input.contextWindow.used / input.contextWindow.size
      : undefined;
  const warn70 = contextRatio !== undefined && contextRatio >= CONTEXT_WARN_RATIO;
  const stopReason = pickStopReason(input, contextRatio);
  return {
    ...(contextRatio !== undefined ? { contextRatio } : {}),
    warn70,
    ...(stopReason ? { stopReason } : {}),
    rotate: Boolean(stopReason && input.hasRemaining),
  };
}

export function buildHandoffNotes(params: {
  readonly reason: F.FillHandoffReason;
  readonly completedKinds: readonly string[];
  readonly remainingKinds: readonly string[];
  readonly modelNote?: string | undefined;
  readonly contextRatio?: number | undefined;
}): string {
  const parts: string[] = [];
  if (params.modelNote?.trim()) parts.push(params.modelNote.trim());
  const pct = params.contextRatio !== undefined ? ` (${String(Math.round(params.contextRatio * 100))}% context)` : "";
  parts.push(`reason=${params.reason}${pct}`);
  if (params.completedKinds.length) parts.push(`closed=[${params.completedKinds.join(",")}]`);
  if (params.remainingKinds.length) parts.push(`remaining=[${params.remainingKinds.join(",")}]`);
  return parts.join("; ");
}

function pruneBlockedCandidates(
  candidates: Map<string, F.FillPlanNode>,
  nodeMap: ReadonlyMap<string, F.FillPlanNode>,
  isRelationBlocked?: (node: F.FillPlanNode, candidates: ReadonlyMap<string, F.FillPlanNode>) => boolean,
): void {
  let changed = true;
  while (changed) {
    changed = false;
    for (const [id, node] of candidates) {
      const depBlocked = node.dependsOn.some(
        (depId) => !candidates.has(depId) && nodeMap.get(depId)?.status !== "done",
      );
      const anyBlocked = (node.dependsOnAny ?? []).some((group) =>
        group.every((depId) => !candidates.has(depId) && nodeMap.get(depId)?.status !== "done"),
      );
      const relBlocked = isRelationBlocked ? isRelationBlocked(node, candidates) : false;
      if (depBlocked || anyBlocked || relBlocked) {
        candidates.delete(id);
        changed = true;
      }
    }
  }
}

function topoSortCandidates(candidates: ReadonlyMap<string, F.FillPlanNode>): F.FillPlanNode[] {
  const ordered: F.FillPlanNode[] = [];
  const visited = new Set<string>();
  const visit = (node: F.FillPlanNode) => {
    if (visited.has(node.id)) return;
    visited.add(node.id);
    for (const depId of node.dependsOn) {
      const dep = candidates.get(depId);
      if (dep) visit(dep);
    }
    for (const group of node.dependsOnAny ?? []) {
      for (const depId of group) {
        const dep = candidates.get(depId);
        if (dep) visit(dep);
      }
    }
    ordered.push(node);
  };
  for (const node of candidates.values()) visit(node);
  return ordered;
}

export function collectAiWave(
  nodeMap: ReadonlyMap<string, F.FillPlanNode>,
  producerId: string,
  isDone: (st: F.FillPlanNodeStatus) => boolean,
  isRelationBlocked?: (node: F.FillPlanNode, candidates: ReadonlyMap<string, F.FillPlanNode>) => boolean,
): F.FillPlanNode[] {
  const candidates = new Map<string, F.FillPlanNode>();
  for (const node of nodeMap.values()) {
    if (node.requiresAi && node.pluginId === producerId && !isDone(node.status) && node.status !== "running") {
      candidates.set(node.id, node);
    }
  }
  if (candidates.size === 0) return [];
  pruneBlockedCandidates(candidates, nodeMap, isRelationBlocked);
  return topoSortCandidates(candidates);
}

const handoffBaseId = (runId: string, producerId: string) => `fill-handoff:${runId}:${producerId}`;
const handoffFactId = (runId: string, producerId: string, sessionNumber: number) =>
  `${handoffBaseId(runId, producerId)}:s${String(sessionNumber)}`;
const HANDOFF_READ_BATCH = 200; // <= GRAPH_MAX_LIMIT (500)
const cacheKey = (scope: F.FillScope, runId: string, producerId: string) =>
  JSON.stringify([scope.graphId, runId, producerId]);

const canOp = (s: RunState, op: string, write = false): boolean => {
  if (!s.catalog.names.has(op)) return false;
  if (!s.runPrincipal) return true;
  if (!s.runPrincipal.allowedOperations.includes(op)) return false;
  return !write || s.runPrincipal.writeOperations.includes(op);
};

export type HandoffCtx = {
  readonly store?: F.FillHandoffStore | undefined;
  readonly cache: Map<string, F.FillFrontierHandoff>;
};

export async function saveFrontierHandoff(
  ctx: HandoffCtx,
  s: RunState,
  scope: F.FillScope,
  handoff: F.FillFrontierHandoff,
): Promise<boolean> {
  ctx.cache.set(cacheKey(scope, handoff.runId, handoff.producerId), handoff);
  if (ctx.store) {
    await ctx.store.save(scope, handoff, s.signal);
    return true;
  }
  if (!canOp(s, "graph.apply", true)) return false;
  // Each session uses its own immutable support fact ID because graph.apply rejects re-supporting an existing ID.
  const id = handoffFactId(handoff.runId, handoff.producerId, handoff.sessionNumber);
  const res = (await s.ops
    .invoke(
      "graph.apply",
      {
        requestId: id,
        changes: [
          {
            kind: "support",
            value: {
              id,
              validFrom: handoff.updatedAt,
              fact: { type: HANDOFF_FACT_TYPE, ...handoff },
            },
          },
        ],
      },
      s.signal,
    )
    .catch(() => undefined)) as { outcome?: string } | undefined;
  return res?.outcome === "committed";
}

const HANDOFF_STRING_KEYS = ["runId", "producerId", "reason", "notes", "commitSha", "updatedAt"] as const;
const HANDOFF_ARRAY_KEYS = ["completedKinds", "remainingKinds", "frontierKinds"] as const;
function asHandoffCandidate(fact: unknown): F.FillFrontierHandoff | undefined {
  if (!fact || typeof fact !== "object") return undefined;
  const { type: _, ...rest } = fact as Record<string, unknown>;
  void _;
  const hasStrings = HANDOFF_STRING_KEYS.every((k) => typeof rest[k] === "string");
  const hasArrays = HANDOFF_ARRAY_KEYS.every((k) => Array.isArray(rest[k]));
  if (!hasStrings || !hasArrays || typeof rest["sessionNumber"] !== "number") return undefined;
  return rest as F.FillFrontierHandoff;
}
function pickNewerHandoff(
  a: F.FillFrontierHandoff | undefined,
  b: F.FillFrontierHandoff | undefined,
): F.FillFrontierHandoff | undefined {
  if (!a) return b;
  if (!b) return a;
  return b.sessionNumber >= a.sessionNumber ? b : a;
}

export async function loadFrontierHandoff(
  ctx: HandoffCtx,
  s: RunState,
  scope: F.FillScope,
  runId: string,
  producerId: string,
): Promise<F.FillFrontierHandoff | undefined> {
  const cached = ctx.cache.get(cacheKey(scope, runId, producerId));
  if (ctx.store) {
    const stored = await ctx.store.load(scope, runId, producerId, s.signal);
    if (stored) {
      const best = pickNewerHandoff(cached, stored);
      if (best) ctx.cache.set(cacheKey(scope, runId, producerId), best);
      return best;
    }
  }
  if (canOp(s, "graph.read")) {
    const baseId = handoffBaseId(runId, producerId);
    const prefix = `${baseId}:s`;
    let bestHit: F.FillFrontierHandoff | undefined;
    let nextSession = 1;
    for (let batchIdx = 0; !s.signal.aborted; batchIdx++) {
      const includeLegacy = batchIdx === 0;
      const count = includeLegacy ? HANDOFF_READ_BATCH - 1 : HANDOFF_READ_BATCH;
      const maxChecked = nextSession + count - 1;
      const ids = includeLegacy ? [baseId] : [];
      for (let sn = nextSession; sn <= maxChecked; sn++) ids.push(`${prefix}${String(sn)}`);
      const idSet = new Set(ids);
      let hitEndOfWindow = false;
      let cursor: string | undefined;
      const seenCursors = new Set<string>();
      do {
        const query = cursor ? { ids, limit: HANDOFF_READ_BATCH, cursor } : { ids, limit: HANDOFF_READ_BATCH };
        const page = (await s.ops.invoke("graph.read", query, s.signal).catch(() => undefined)) as
          | { items?: readonly { id?: string; fact?: unknown }[]; cursor?: string }
          | undefined;
        for (const item of page?.items ?? []) {
          if (item.id && idSet.has(item.id)) {
            const candidate = asHandoffCandidate(item.fact);
            if (!candidate) continue;
            if (candidate.sessionNumber >= maxChecked) hitEndOfWindow = true;
            bestHit = pickNewerHandoff(bestHit, candidate);
          }
        }
        cursor = page?.cursor;
        if (cursor) {
          if (seenCursors.has(cursor)) break;
          seenCursors.add(cursor);
        }
      } while (cursor && !s.signal.aborted);
      if (!hitEndOfWindow) break;
      nextSession = maxChecked + 1;
    }
    // Targeted prefix lookup avoids full-graph scans on empty caches and handles non-contiguous session numbers.
    if (!cached && !s.signal.aborted) {
      let cursor: string | undefined;
      const seenCursors = new Set<string>();
      do {
        const query = cursor
          ? { idPrefix: prefix, limit: HANDOFF_READ_BATCH, cursor }
          : { idPrefix: prefix, limit: HANDOFF_READ_BATCH };
        const page = (await s.ops.invoke("graph.read", query, s.signal).catch(() => undefined)) as
          | { items?: readonly { id?: string; fact?: unknown }[]; cursor?: string }
          | undefined;
        for (const item of page?.items ?? []) {
          if (item.id && item.id.startsWith(prefix)) {
            const candidate = asHandoffCandidate(item.fact);
            if (candidate) bestHit = pickNewerHandoff(bestHit, candidate);
          }
        }
        cursor = page?.cursor;
        if (cursor) {
          if (seenCursors.has(cursor)) break;
          seenCursors.add(cursor);
        }
      } while (cursor && !s.signal.aborted);
    }
    if (bestHit) {
      const best = pickNewerHandoff(cached, bestHit);
      if (best) ctx.cache.set(cacheKey(scope, runId, producerId), best);
      return best;
    }
  }
  return cached;
}
