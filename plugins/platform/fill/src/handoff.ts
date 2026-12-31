import type { AiContextWindow } from "@madarch/contract-ai";
import type * as F from "@madarch/contract-fill";
import type { RunState } from "./executor.ts";

export const CONTEXT_WARN_RATIO = 0.7;
export const CONTEXT_STOP_RATIO = 0.8;
export const DEFAULT_CONTINUOUS_TIMEOUT_MS = 15 * 60 * 1000;
export const DEFAULT_CONTINUOUS_MAX_TURNS = 100;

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

const cacheKey = (scope: F.FillScope, runId: string, producerId: string) =>
  JSON.stringify([scope.graphId, scope.subject, runId, producerId]);

export type HandoffCtx = {
  readonly store?: F.FillHandoffStore | undefined;
  readonly cache: Map<string, F.FillFrontierHandoff>;
};

export async function saveFrontierHandoff(
  ctx: HandoffCtx,
  s: Pick<RunState, "signal">,
  scope: F.FillScope,
  handoff: F.FillFrontierHandoff,
): Promise<boolean> {
  ctx.cache.set(cacheKey(scope, handoff.runId, handoff.producerId), handoff);
  if (!ctx.store) return false;
  const result = await ctx.store.save(scope, handoff, s.signal).then(
    () => true,
    () => false,
  );
  return result;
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
  s: Pick<RunState, "signal">,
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
  return cached;
}
