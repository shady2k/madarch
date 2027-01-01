import { t } from "./messages.ts";
import type { Graph, Scope } from "@madarch/contract-graph";
import type { OperationContext, OperationSpec, Operations } from "@madarch/contract-operations";
import { seedSchema } from "./tracker.operation-schemas.ts";
import { buildSeedDataset } from "./seed.ts";
import type { SeedRelations, WorkspaceEdge, WorkspaceEntity } from "./seed-data.ts";

export interface PresetRuntime {
  readonly backend: Pick<Graph, "read">;
  readonly resolveScope: (context: OperationContext) => Scope;
  readonly relations: SeedRelations;
  readonly lifecycle: AbortSignal;
  readonly maxPages: number;
  readonly pageSize: number;
}

function parseRequestId(input: unknown): string {
  const data = record(input);
  const id = data["requestId"];
  if (Object.keys(data).length !== 1 || typeof id !== "string" || !id.trim()) throw new Error("Expected requestId");
  return id;
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

type Existing = { node: Set<string>; edge: Set<string>; edgeKey: Set<string> };
function addId(ids: Existing, item: unknown) {
  const { kind, value } = record(item);
  const entry = record(value);
  const id = entry["id"];
  if (kind === "node" && typeof id === "string") ids.node.add(id);
  if (kind === "edge") {
    if (typeof id === "string") ids.edge.add(id);
    const [type, fromId, toId] = [entry["relationType"], entry["fromId"], entry["toId"]];
    if (typeof type === "string" && typeof fromId === "string" && typeof toId === "string") {
      ids.edgeKey.add(`${type}\0${fromId}\0${toId}`);
    }
  }
}

async function readExistingIds(rt: PresetRuntime, scope: Scope, signal: AbortSignal) {
  const ids: Existing = { node: new Set(), edge: new Set(), edgeKey: new Set() };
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

type Seed = {
  invoke: Operations["invoke"];
  ids: Existing;
  relations: SeedRelations;
  requestId: string;
  writes: number;
};

const rolledBack = new Error("Seed write rolled back");
const unknown = new Error("Seed write outcome unknown");
const outcomes = new Map<unknown, string>([
  [rolledBack, "rolled_back"],
  [unknown, "unknown"],
]);

async function write(seed: Seed, name: string, key: string, input: Record<string, unknown>) {
  const r = record(
    await seed.invoke(name, { ...input, requestId: JSON.stringify(["tracker.seed", seed.requestId, name, key]) }),
  );
  if (r["outcome"] !== "committed") throw r["outcome"] === "rolled_back" ? rolledBack : unknown;
  seed.writes++;
  return r["value"];
}

function readCreatedId(result: unknown): string {
  const id = record(record(result)["entity"])["id"];
  if (typeof id !== "string") throw unknown;
  return id;
}

const CREATE_OPS: Readonly<Record<WorkspaceEntity["entityType"], string>> = {
  product: "product.create",
  milestone: "milestone.create",
  task: "task.create",
  defect: "defect.create",
  person: "person.create",
};

const LINK_OPS: Readonly<Record<WorkspaceEdge["relationKey"], string>> = {
  milestone_product: "milestone.relation.link",
  affects: "defect.relation.link",
  owns: "person.relation.link",
  executes: "person.relation.link",
  blocks: "task.relation.link",
};

const RESOLVE_OPS: Readonly<Partial<Record<WorkspaceEntity["entityType"], string>>> = {
  product: "product.resolve",
  milestone: "milestone.resolve",
  defect: "defect.resolve",
  person: "person.resolve",
};

const RESOLVE_KEYS: Readonly<Partial<Record<WorkspaceEntity["entityType"], string>>> = {
  product: "identifier",
  milestone: "identifier",
  defect: "name",
  person: "uid",
};

async function seedNode(
  seed: Seed,
  { id, entityType, title, ...fields }: WorkspaceEntity,
  ids: ReadonlyMap<string, string>,
) {
  if (entityType === "task") {
    if (seed.ids.node.has(id)) return { id, created: false };
    const causeId = fields["causeId"];
    const payload = {
      ...fields,
      id,
      title,
      ...(typeof causeId === "string" ? { causeId: ids.get(causeId) ?? causeId } : {}),
    };
    return { id: readCreatedId(await write(seed, CREATE_OPS[entityType], id, payload)), created: true };
  }
  const resolveOp = RESOLVE_OPS[entityType];
  const keyField = RESOLVE_KEYS[entityType];
  if (resolveOp && keyField) {
    const keyValue = fields[keyField];
    if (typeof keyValue === "string") {
      const found = await seed.invoke(resolveOp, { [keyField]: keyValue });
      if (found) return { id: readCreatedId(found), created: false };
    }
  }
  return { id: readCreatedId(await write(seed, CREATE_OPS[entityType], id, { ...fields })), created: true };
}

async function seedLink(seed: Seed, edge: WorkspaceEdge, ids: ReadonlyMap<string, string>) {
  const fromId = ids.get(edge.fromId);
  const toId = ids.get(edge.toId);
  if (!fromId || !toId) throw new Error("Missing seed endpoint");
  const id = `${edge.relationType}:${fromId}:${toId}`;
  const key = `${edge.relationType}\0${fromId}\0${toId}`;
  if (seed.ids.edge.has(id) || seed.ids.edgeKey.has(key)) return false;
  await write(seed, LINK_OPS[edge.relationKey], id, {
    relationType: edge.relationType,
    fromId,
    toId,
    note: edge.note,
  });
  return true;
}

async function seedDataset(seed: Seed) {
  const { entities, edges } = buildSeedDataset(seed.relations);
  const ids = new Map<string, string>();
  let createdNodes = 0;
  let createdEdges = 0;
  for (const row of entities) {
    const result = await seedNode(seed, row, ids);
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
  if (![scope.graphId, scope.subject, scope.revision].every(Boolean) || !ctx.invoke) throw new Error("Forbidden");
  const call = ctx.invoke;
  const seed: Seed = {
    invoke: (name, input) => call(name, input, signal),
    ids: await readExistingIds(rt, scope, signal),
    relations: rt.relations,
    requestId,
    writes: 0,
  };
  try {
    return { outcome: "committed", value: await seedDataset(seed) };
  } catch (error) {
    if (seed.writes > 0) return { outcome: "unknown" };
    const outcome = outcomes.get(error);
    if (outcome) return { outcome };
    throw error;
  }
}

export function seedOp(rt: PresetRuntime): OperationSpec {
  return {
    name: "tracker.seed",
    description: t("idempotently-seed-starter-tracker-products-milestones-defects-tasks-and-people"),
    locales: { en: { title: "Seed tracker workspace" }, ru: { title: "Наполнение пространства трекера" } },
    permission: "tracker.write",
    inputSchema: seedSchema,
    mode: "write",
    handler: (raw, ctx) => seedWorkspace(rt, parseRequestId(raw), ctx),
  };
}
