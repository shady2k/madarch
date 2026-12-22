import { t } from "./messages.ts";
import type { ApplyOutcome, Graph, Scope } from "@madarch/contract-graph";
import type { OperationContext, OperationSchema, OperationSpec, Operations } from "@madarch/contract-operations";
import { buildSeedDataset } from "./seed.ts";
import type { WorkspaceEdge, WorkspaceEntity } from "./seed-data.ts";

export interface PresetRuntime {
  readonly backend: Pick<Graph, "read">;
  readonly resolveScope: (context: OperationContext) => Scope;
  readonly lifecycle: AbortSignal;
  readonly maxPages: number;
  readonly pageSize: number;
}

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

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function addId(ids: Set<string>, item: unknown) {
  const { kind, value } = record(item);
  const id = record(value)["id"];
  if ((kind === "node" || kind === "edge") && typeof id === "string") ids.add(`${kind}:${id}`);
}

async function readExistingIds(rt: PresetRuntime, scope: Scope, signal: AbortSignal) {
  const ids = new Set<string>();
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let i = 0; i < rt.maxPages; i++) {
    signal.throwIfAborted();
    const page = await rt.backend.read(scope, { limit: rt.pageSize, ...(cursor ? { cursor } : {}) }, signal);
    for (const item of page.items) addId(ids, item);
    if (page.cursor === undefined) return ids;
    if (seen.has(page.cursor)) throw new Error("Repeated graph cursor");
    seen.add(page.cursor);
    cursor = page.cursor;
  }
  throw new Error("Graph pagination limit exceeded");
}

class SeedWriteError extends Error {
  constructor(readonly outcome: ApplyOutcome["outcome"]) {
    super("Seed write did not complete");
  }
}

type Seed = { invoke: Operations["invoke"]; ids: Set<string>; requestId: string; writes: number };
const ownerName = "madarch kernel-v2";

async function write(seed: Seed, name: string, key: string, input: Record<string, unknown>) {
  const r = record(
    await seed.invoke(name, { ...input, requestId: JSON.stringify(["dev.seed", seed.requestId, name, key]) }),
  );
  if (r["outcome"] !== "committed")
    throw new SeedWriteError(r["outcome"] === "rolled_back" ? "rolled_back" : "unknown");
  seed.writes++;
  return r["value"];
}

function entityId(result: unknown): string {
  const id = record(record(result)["entity"])["id"];
  if (typeof id !== "string") throw new SeedWriteError("unknown");
  return id;
}

async function resolveOwner(seed: Seed) {
  const input = { name: ownerName };
  const found = await seed.invoke("service.resolve", input);
  return entityId(found ?? (await write(seed, "service.create", ownerName, input)));
}

async function seedNode(seed: Seed, { id, entityType, ...fields }: WorkspaceEntity, ownerId: string | undefined) {
  if (seed.ids.has(`node:${id}`)) return { id, created: false };
  const op = `${entityType}.create`;
  if (entityType !== "component") return { id: entityId(await write(seed, op, id, { ...fields, id })), created: true };
  const key = { name: fields.title, ownerId };
  const found = await seed.invoke("component.resolve", key);
  return found
    ? { id: entityId(found), created: false }
    : { id: entityId(await write(seed, op, id, { ...fields, ...key })), created: true };
}

const owner = { decides: "adr", describes: "diagram", depends_on: "component", implements: "task", blocks: "task" };
async function seedLink(seed: Seed, edge: WorkspaceEdge, ids: ReadonlyMap<string, string>) {
  const fromId = ids.get(edge.fromId);
  const toId = ids.get(edge.toId);
  if (!fromId || !toId) throw new Error("Missing seed endpoint");
  const id = `${edge.relationType}:${fromId}:${toId}`;
  if (seed.ids.has(`edge:${id}`)) return false;
  await write(seed, `${owner[edge.relationType]}.relation.link`, id, { ...edge, fromId, toId });
  return true;
}

async function seedDataset(seed: Seed) {
  const { entities, edges } = buildSeedDataset();
  const needsOwner = entities.some(({ id, entityType }) => entityType === "component" && !seed.ids.has(`node:${id}`));
  const ownerId = needsOwner ? await resolveOwner(seed) : undefined;
  const ids = new Map<string, string>();
  let createdNodes = 0;
  let createdEdges = 0;
  for (const row of entities) {
    const result = await seedNode(seed, row, ownerId);
    ids.set(row.id, result.id);
    createdNodes += Number(result.created);
  }
  for (const edge of edges) createdEdges += Number(await seedLink(seed, edge, ids));
  return {
    createdNodes,
    createdEdges,
    skippedNodes: entities.length - createdNodes,
    skippedEdges: edges.length - createdEdges,
  };
}

async function seedWorkspace(rt: PresetRuntime, requestId: string, ctx: OperationContext) {
  const signal = AbortSignal.any([rt.lifecycle, ctx.signal]);
  const scope = rt.resolveScope(ctx);
  if (!scope.graphId || !scope.subject || !scope.revision || !ctx.invoke) throw new Error("Forbidden");
  const call = ctx.invoke;
  const seed: Seed = {
    invoke: (name, input) => call(name, input, signal),
    ids: await readExistingIds(rt, scope, signal),
    requestId,
    writes: 0,
  };
  try {
    return { outcome: "committed", value: await seedDataset(seed) };
  } catch (error) {
    if (seed.writes > 0) return { outcome: "unknown" };
    if (error instanceof SeedWriteError) return { outcome: error.outcome };
    throw error;
  }
}

export function seedOp(rt: PresetRuntime): OperationSpec {
  return {
    name: "dev.seed",
    description: t("idempotently-seed-starter-kernel-v2-components-adrs-diagrams-tasks-and-links"),
    permission: "dev.write",
    inputSchema: requestIdSchema,
    mode: "write",
    handler: (raw, ctx) => seedWorkspace(rt, (raw as { requestId: string }).requestId, ctx),
  };
}
