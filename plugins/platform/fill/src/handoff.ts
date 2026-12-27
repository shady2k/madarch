import type * as F from "@madarch/contract-fill";
import type { RunState } from "./executor.ts";

export const CONTEXT_WARN_RATIO = 0.7;
export const CONTEXT_STOP_RATIO = 0.8;
export const DEFAULT_CONTINUOUS_TIMEOUT_MS = 15 * 60 * 1000;
export const DEFAULT_CONTINUOUS_MAX_TURNS = 100;

const HANDOFF_FACT_TYPE = "fill.handoff";

export type RotationInput = {
  readonly totalTokens: number | null;
  readonly maxTokens?: number | undefined;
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

function pickStopReason(input: RotationInput, contextRatio: number | undefined, warn70: boolean) {
  const rules: readonly (readonly [boolean, F.FillHandoffReason])[] = [
    [contextRatio !== undefined && contextRatio >= CONTEXT_STOP_RATIO, "context_limit_80"],
    [input.tokenBudgetExceeded, "token_budget_exceeded"],
    [input.elapsedMs >= input.timeoutMs, "timeout"],
    [input.turnsUsed >= input.maxTurns, "max_turns"],
    [warn70 && input.hasRemaining, "context_warn_70"],
    [input.hasHandoffNote && input.hasRemaining, "continue"],
    [input.isPartial && input.hasRemaining, "partial"],
  ];
  return rules.find(([hit]) => hit)?.[1];
}

export function evaluateSessionRotation(input: RotationInput): RotationDecision {
  const contextRatio =
    input.maxTokens !== undefined && input.maxTokens > 0 && input.totalTokens !== null
      ? input.totalTokens / input.maxTokens
      : undefined;
  const warn70 = contextRatio !== undefined && contextRatio >= CONTEXT_WARN_RATIO;
  const stopReason = pickStopReason(input, contextRatio, warn70);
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
): void {
  let changed = true;
  while (changed) {
    changed = false;
    for (const [id, node] of candidates) {
      const blocked = node.dependsOn.some((depId) => !candidates.has(depId) && nodeMap.get(depId)?.status !== "done");
      if (blocked) {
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
    ordered.push(node);
  };
  for (const node of candidates.values()) visit(node);
  return ordered;
}

export function collectAiWave(
  nodeMap: ReadonlyMap<string, F.FillPlanNode>,
  producerId: string,
  isDone: (st: F.FillPlanNodeStatus) => boolean,
): F.FillPlanNode[] {
  const candidates = new Map<string, F.FillPlanNode>();
  for (const node of nodeMap.values()) {
    if (node.requiresAi && node.pluginId === producerId && !isDone(node.status) && node.status !== "running") {
      candidates.set(node.id, node);
    }
  }
  if (candidates.size === 0) return [];
  pruneBlockedCandidates(candidates, nodeMap);
  return topoSortCandidates(candidates);
}

const handoffId = (runId: string, producerId: string) => `fill-handoff:${runId}:${producerId}`;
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
  const id = handoffId(handoff.runId, handoff.producerId);
  await s.ops.invoke(
    "graph.apply",
    {
      requestId: `${id}:s${String(handoff.sessionNumber)}`,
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
  );
  return true;
}

export async function loadFrontierHandoff(
  ctx: HandoffCtx,
  s: RunState,
  scope: F.FillScope,
  runId: string,
  producerId: string,
): Promise<F.FillFrontierHandoff | undefined> {
  if (ctx.store) {
    const stored = await ctx.store.load(scope, runId, producerId, s.signal);
    if (stored) {
      ctx.cache.set(cacheKey(scope, runId, producerId), stored);
      return stored;
    }
  }
  if (canOp(s, "graph.read")) {
    const id = handoffId(runId, producerId);
    const page = (await s.ops.invoke("graph.read", { limit: 100 }, s.signal).catch(() => undefined)) as
      | { items?: readonly { id?: string; fact?: unknown }[] }
      | undefined;
    const hit = page?.items?.find((item) => item.id === id && item.fact && typeof item.fact === "object");
    if (hit?.fact) {
      const { type: _, ...rest } = hit.fact as Record<string, unknown>;
      void _;
      const loaded = rest as unknown as F.FillFrontierHandoff;
      ctx.cache.set(cacheKey(scope, runId, producerId), loaded);
      return loaded;
    }
  }
  return ctx.cache.get(cacheKey(scope, runId, producerId));
}
