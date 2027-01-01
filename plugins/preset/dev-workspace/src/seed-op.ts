import { t } from "./messages.ts";
import { graphRow, type Graph, type Scope } from "@madarch/contract-graph";
import type { OperationContext, OperationSpec, Operations } from "@madarch/contract-operations";
import { seedSchema } from "./dev-workspace.operation-schemas.ts";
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
function parseRequestId(input: Parameters<OperationSpec["handler"]>[0]): string {
  const data = record(input);
  const id = data["requestId"];
  if (Object.keys(data).length !== 1 || typeof id !== "string" || !id.trim()) throw new Error("Expected requestId");
  return id;
}
function record(value: Awaited<ReturnType<Operations["invoke"]>>) {
  return graphRow.safeParse(value).data ?? {};
}
type Existing = Record<"node" | "edge", Set<string>>;
function addId(ids: Existing, item: Awaited<ReturnType<Graph["read"]>>["items"][number]) {
  const { kind, value } = record(item);
  const id = record(value)["id"];
  if ((kind === "node" || kind === "edge") && typeof id === "string") ids[kind].add(id);
}
async function readExistingIds(rt: PresetRuntime, scope: Scope, signal: AbortSignal) {
  const ids: Existing = { node: new Set(), edge: new Set() };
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
const ownerName = "madarch kernel-v2";
const rolledBack = new Error("Seed write rolled back");
const unknown = new Error("Seed write outcome unknown");
async function write(seed: Seed, name: string, key: string, input: object) {
  const r = record(
    await seed.invoke(name, { ...input, requestId: JSON.stringify(["dev.seed", seed.requestId, name, key]) }),
  );
  if (r["outcome"] !== "committed") throw r["outcome"] === "rolled_back" ? rolledBack : unknown;
  seed.writes++;
  return r["value"];
}
function readCreatedId(result: Awaited<ReturnType<Operations["invoke"]>>): string {
  const id = record(record(result)["entity"])["id"];
  if (typeof id !== "string") throw unknown;
  return id;
}
async function resolveOwner(seed: Seed) {
  const input = { name: ownerName };
  const found = await seed.invoke("service.resolve", input);
  return readCreatedId(found ?? (await write(seed, "service.create", ownerName, input)));
}
async function resolveCause(seed: Seed) {
  const key = { identifier: "FR-DEV-WORKSPACE" };
  const found = await seed.invoke("requirement.resolve", key);
  return readCreatedId(
    found ??
      (await write(seed, "requirement.create", key.identifier, {
        ...key,
        statement: "Ship a developer workspace with task tracking and architecture records.",
      })),
  );
}
async function seedNode(
  seed: Seed,
  { id, entityType, ...fields }: WorkspaceEntity,
  ownerId: string | undefined,
  causeId: string | undefined,
) {
  if (seed.ids.node.has(id)) return { id, created: false };
  const op = `${entityType}.create`;
  if (entityType !== "component")
    return {
      id: readCreatedId(await write(seed, op, id, { ...fields, id, ...(entityType === "task" ? { causeId } : {}) })),
      created: true,
    };
  const key = { name: fields.title, ownerId };
  const found = await seed.invoke("component.resolve", key);
  return found
    ? { id: readCreatedId(found), created: false }
    : { id: readCreatedId(await write(seed, op, id, { ...fields, ...key })), created: true };
}
const owner = { decides: "adr", describes: "diagram", depends_on: "component", implements: "task", blocks: "task" };
async function seedLink(seed: Seed, edge: WorkspaceEdge, ids: ReadonlyMap<string, string>) {
  const fromId = ids.get(edge.fromId);
  const toId = ids.get(edge.toId);
  if (!fromId || !toId) throw new Error("Missing seed endpoint");
  const id = `${edge.relationType}:${fromId}:${toId}`;
  if (seed.ids.edge.has(id)) return false;
  await write(seed, `${owner[edge.relationKey]}.relation.link`, id, {
    relationType: edge.relationType,
    fromId,
    toId,
    note: edge.note,
  });
  return true;
}
async function seedDataset(seed: Seed) {
  const { entities, edges } = buildSeedDataset(seed.relations);
  const needsOwner = entities.some(({ id, entityType }) => entityType === "component" && !seed.ids.node.has(id));
  const ownerId = needsOwner ? await resolveOwner(seed) : undefined;
  const needsCause = entities.some(({ id, entityType }) => entityType === "task" && !seed.ids.node.has(id));
  const causeId = needsCause ? await resolveCause(seed) : undefined;
  const ids = new Map<string, string>();
  let createdNodes = 0;
  let createdEdges = 0;
  for (const row of entities) {
    const result = await seedNode(seed, row, ownerId, causeId);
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
    if (error === rolledBack) return { outcome: "rolled_back" };
    if (error === unknown) return { outcome: "unknown" };
    throw error;
  }
}
export function seedOp(rt: PresetRuntime): OperationSpec {
  return {
    name: "dev.seed",
    description: t("idempotently-seed-starter-kernel-v2-components-adrs-diagrams-tasks-and-links"),
    locales: { en: { title: "Seed dev workspace" }, ru: { title: "Наполнение учебного пространства" } },
    permission: "dev.write",
    inputSchema: seedSchema,
    mode: "write",
    handler: (raw, ctx) => seedWorkspace(rt, parseRequestId(raw), ctx),
  };
}
