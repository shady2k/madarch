import {
  fillHandoffStore,
  type FillHandoffStore,
  type FillFrontierHandoff,
  type FillScope,
} from "@madarch/contract-fill";
import { graph, type Graph } from "@madarch/contract-graph";
import type { Plugin } from "@madarch/plugin-api";

const HANDOFF_FACT_TYPE = "fill.handoff";
const handoffBaseId = (runId: string, producerId: string) => `fill-handoff:${runId}:${producerId}`;
const handoffFactId = (runId: string, producerId: string, sessionNumber: number) =>
  `${handoffBaseId(runId, producerId)}:s${String(sessionNumber)}`;
const HANDOFF_READ_BATCH = 200;
const HANDOFF_STRING_KEYS = ["runId", "producerId", "reason", "notes", "commitSha", "updatedAt"] as const;
const HANDOFF_ARRAY_KEYS = ["completedKinds", "remainingKinds", "frontierKinds"] as const;
function asHandoffCandidate(fact: unknown): FillFrontierHandoff | undefined {
  if (!fact || typeof fact !== "object") return undefined;
  const { type, ...rest } = fact as Record<string, unknown>;
  if (type !== HANDOFF_FACT_TYPE) return undefined;
  const hasStrings = HANDOFF_STRING_KEYS.every((k) => typeof rest[k] === "string");
  const hasArrays = HANDOFF_ARRAY_KEYS.every((k) => Array.isArray(rest[k]));
  if (!hasStrings || !hasArrays || typeof rest["sessionNumber"] !== "number") return undefined;
  return rest as FillFrontierHandoff;
}

function checkpointRow(item: unknown): item is { id: string; fact: unknown } {
  return Boolean(item && typeof item === "object" && "fact" in item && "id" in item && typeof item.id === "string");
}
function newerCheckpoint(a: FillFrontierHandoff | undefined, b: FillFrontierHandoff | undefined) {
  return b && (!a || b.sessionNumber >= a.sessionNumber) ? b : a;
}
function checkpointIn(item: unknown, runId: string, producerId: string) {
  if (!checkpointRow(item)) return undefined;
  const handoff = asHandoffCandidate(item.fact);
  if (handoff?.runId !== runId || handoff.producerId !== producerId) return undefined;
  const base = handoffBaseId(runId, producerId);
  return item.id === base || item.id === handoffFactId(runId, producerId, handoff.sessionNumber) ? handoff : undefined;
}

async function readHandoff(backend: Graph, scope: FillScope, runId: string, producerId: string, signal: AbortSignal) {
  const base = handoffBaseId(runId, producerId);
  const idPrefix = `${base}:s`;
  const legacy = await backend.read(scope, { ids: [base], limit: 1, includeJustifications: true }, signal);
  let latest = checkpointIn(legacy.items[0], runId, producerId);
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    signal.throwIfAborted();
    const page = await backend.read(
      scope,
      { idPrefix, limit: HANDOFF_READ_BATCH, includeJustifications: true, ...(cursor && { cursor }) },
      signal,
    );
    for (const item of page.items) latest = newerCheckpoint(latest, checkpointIn(item, runId, producerId));
    cursor = page.cursor;
    if (cursor && seen.has(cursor)) throw new Error("Repeated checkpoint cursor");
    if (cursor) seen.add(cursor);
  } while (cursor);
  signal.throwIfAborted();
  return latest;
}

export function graphHandoffStore(backend: Graph): FillHandoffStore {
  return {
    async save(scope, handoff, signal) {
      const id = handoffFactId(handoff.runId, handoff.producerId, handoff.sessionNumber);
      const result = await backend.apply(
        scope,
        id,
        [
          {
            kind: "support",
            value: { id, validFrom: handoff.updatedAt, fact: { type: HANDOFF_FACT_TYPE, ...handoff } },
          },
        ],
        signal,
      );
      if (result.outcome !== "committed") throw new Error(`Checkpoint persistence ${result.outcome}`);
    },
    load: (scope, runId, producerId, signal) => readHandoff(backend, scope, runId, producerId, signal),
  };
}

export function createFillHandoffPlugin(): Plugin {
  return {
    manifest: { id: "fill-handoffs", version: "1.0.0", requires: [graph], provides: [fillHandoffStore] },
    setup(ctx) {
      const backend = ctx.get(graph);
      if (!backend) throw new Error("Missing graph for fill checkpoints");
      ctx.provide(fillHandoffStore, graphHandoffStore(backend));
    },
  };
}
