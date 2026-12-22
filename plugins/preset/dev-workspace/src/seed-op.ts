import { t } from "./messages.ts";
import type { ApplyOutcome, Change, Graph, Scope } from "@madarch/contract-graph";
import type { OperationContext, OperationSchema, OperationSpec } from "@madarch/contract-operations";
import { buildSeedDataset } from "./seed.ts";

export interface PresetRuntime {
  readonly backend: Graph;
  readonly resolveScope: (context: OperationContext) => Scope;
  readonly lifecycle: AbortSignal;
  readonly assertActive: () => void;
  readonly maxPages: number;
  readonly pageSize: number;
  readonly now: () => string;
}

const OUTCOMES = new Set<string>(["rolled_back", "committed", "unknown"]);

const requestIdSchema: OperationSchema = {
  parse(input: unknown) {
    if (typeof input !== "object" || input === null || Array.isArray(input)) throw new Error("input must be an object");
    const rec = input as Record<string, unknown>;
    if (Object.keys(rec).some((k) => k !== "requestId")) throw new Error("Unexpected input field");
    const requestId = rec["requestId"];
    if (typeof requestId !== "string" || !requestId.trim()) throw new Error("requestId must be a non-empty string");
    return { requestId };
  },
};

function recordIdOf(item: unknown, kind: "node" | "edge"): string | undefined {
  if (typeof item !== "object" || item === null || Array.isArray(item)) return undefined;
  const rec = item as Record<string, unknown>;
  if (rec["kind"] !== kind || typeof rec["value"] !== "object" || rec["value"] === null) return undefined;
  const id = (rec["value"] as Record<string, unknown>)["id"];
  return typeof id === "string" ? id : undefined;
}

async function readExistingIds(rt: PresetRuntime, scope: Scope, signal: AbortSignal) {
  const nodes = new Set<string>();
  const edges = new Set<string>();
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let i = 0; i < rt.maxPages; i++) {
    signal.throwIfAborted();
    const page = await rt.backend.read(
      scope,
      { limit: rt.pageSize, ...(cursor !== undefined ? { cursor } : {}) },
      signal,
    );
    signal.throwIfAborted();
    for (const item of page.items) {
      const nodeId = recordIdOf(item, "node");
      const edgeId = recordIdOf(item, "edge");
      if (nodeId !== undefined) nodes.add(nodeId);
      if (edgeId !== undefined) edges.add(edgeId);
    }
    if (page.cursor === undefined || seen.has(page.cursor)) return { nodes, edges };
    seen.add(page.cursor);
    cursor = page.cursor;
  }
  throw new Error("Graph pagination limit exceeded");
}

function extractOutcome(value: unknown): ApplyOutcome {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const outcome = (value as Record<string, unknown>)["outcome"];
    if (typeof outcome === "string" && OUTCOMES.has(outcome)) {
      return Object.freeze({ outcome: outcome as ApplyOutcome["outcome"] });
    }
  }
  return Object.freeze({ outcome: "unknown" as const });
}

async function safeApply(
  rt: PresetRuntime,
  scope: Scope,
  requestId: string,
  changes: readonly Change[],
  signal: AbortSignal,
) {
  try {
    return extractOutcome(await rt.backend.apply(scope, requestId, changes, signal));
  } catch {
    return Object.freeze({ outcome: "unknown" as const });
  }
}

export function seedOp(rt: PresetRuntime): OperationSpec {
  return {
    name: "dev.seed",
    description: t("idempotently-seed-starter-kernel-v2-components-adrs-diagrams-tasks-and-links"),
    permission: "dev.write",
    inputSchema: requestIdSchema,
    mode: "write",
    handler: async (raw, ctx) => {
      rt.assertActive();
      const signal = AbortSignal.any([rt.lifecycle, ctx.signal]);
      signal.throwIfAborted();
      const scope = rt.resolveScope(ctx);
      if (!scope.graphId || !scope.subject || !scope.revision) throw new Error("Forbidden");
      const existing = await readExistingIds(rt, scope, signal);
      rt.assertActive();
      const dataset = buildSeedDataset(ctx.principal.id, rt.now());
      const newNodes = dataset.entities.filter((e) => !existing.nodes.has(e.id));
      const newEdges = dataset.edges.filter((e) => !existing.edges.has(e.id));
      const summary = {
        createdNodes: newNodes.length,
        createdEdges: newEdges.length,
        skippedNodes: dataset.entities.length - newNodes.length,
        skippedEdges: dataset.edges.length - newEdges.length,
      };
      const changes: Change[] = [
        ...newNodes.map((value) => ({ kind: "node", value })),
        ...newEdges.map((value) => ({ kind: "edge", value })),
      ];
      if (changes.length === 0) return Object.freeze({ outcome: "committed" as const, value: summary });
      const res = await safeApply(rt, scope, (raw as { requestId: string }).requestId, changes, signal);
      return res.outcome === "committed" ? Object.freeze({ outcome: res.outcome, value: summary }) : res;
    },
  };
}
