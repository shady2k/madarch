import { t } from "./messages.ts";
import { decodeGraphReadRow, graphRow, type Graph, type GraphRow, type Scope } from "@madarch/contract-graph";
import { defineOperation, type OperationContext, type OperationSpec } from "@madarch/contract-operations";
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

type OpResult = { readonly outcome?: string; readonly value?: GraphRow };
const parseRow = (raw: Parameters<typeof graphRow.safeParse>[0]): GraphRow => graphRow.safeParse(raw).data ?? {};
const parseWrite = (raw: Parameters<typeof graphRow.safeParse>[0]): OpResult => {
  const row = parseRow(raw);
  const outcome = typeof row["outcome"] === "string" ? row["outcome"] : undefined;
  const value = graphRow.safeParse(row["value"]).data;
  return { ...(outcome !== undefined ? { outcome } : {}), ...(value !== undefined ? { value } : {}) };
};
const parseMaybeEntity = (raw: Parameters<typeof graphRow.safeParse>[0]): GraphRow | null => {
  const row = graphRow.safeParse(raw).data;
  return row ?? null;
};
const parseRequestId = (input: Parameters<typeof graphRow.safeParse>[0]): string => {
  const data = parseRow(input);
  const id = data["requestId"];
  if (Object.keys(data).length !== 1 || typeof id !== "string" || !id.trim()) throw new Error("Expected requestId");
  return id;
};
const readCreatedId = (result: GraphRow | null | undefined): string => {
  const entity = result ? graphRow.safeParse(result["entity"]).data : undefined;
  const id = entity?.["id"];
  if (typeof id !== "string") throw unknown;
  return id;
};

const opCreate = (name: string) => defineOperation<GraphRow, OpResult>(name, parseWrite);
const opResolve = (name: string) => defineOperation<GraphRow, GraphRow | null>(name, parseMaybeEntity);
const opGet = (name: string) => defineOperation<GraphRow, GraphRow>(name, parseRow);
const opLink = (name: string) => defineOperation<GraphRow, OpResult>(name, parseWrite);

const CREATE_OPS = {
  product: opCreate("product.create"),
  milestone: opCreate("milestone.create"),
  task: opCreate("task.create"),
  defect: opCreate("defect.create"),
  person: opCreate("person.create"),
} as const;
const RESOLVE_OPS = {
  product: opResolve("product.resolve"),
  milestone: opResolve("milestone.resolve"),
  defect: opResolve("defect.resolve"),
  person: opResolve("person.resolve"),
} as const;
const GET_OPS = {
  milestone_product: opGet("milestone.get"),
  affects: opGet("defect.get"),
  owns: opGet("person.get"),
  executes: opGet("person.get"),
  blocks: opGet("task.get"),
} as const;
const LINK_OPS = {
  milestone_product: opLink("milestone.relation.link"),
  affects: opLink("defect.relation.link"),
  owns: opLink("person.relation.link"),
  executes: opLink("person.relation.link"),
  blocks: opLink("task.relation.link"),
} as const;

const rolledBack = new Error("Seed write rolled back");
const unknown = new Error("Seed write outcome unknown");
const outcomes = new Map<Error, string>([
  [rolledBack, "rolled_back"],
  [unknown, "unknown"],
]);

type Invoker = Parameters<ReturnType<typeof opCreate>["call"]>[0];
type Seed = {
  readonly rt: PresetRuntime;
  readonly scope: Scope;
  readonly signal: AbortSignal;
  readonly invoker: Invoker;
  readonly relations: SeedRelations;
  readonly requestId: string;
  writes: number;
};

async function write(seed: Seed, op: ReturnType<typeof opCreate>, key: string, input: GraphRow) {
  const res = await op.call(seed.invoker, {
    ...input,
    requestId: JSON.stringify(["tracker.seed", seed.requestId, op.name, key]),
  });
  if (res.outcome !== "committed") throw res.outcome === "rolled_back" ? rolledBack : unknown;
  seed.writes++;
  return res.value;
}

function createPayload(row: WorkspaceEntity, ids: ReadonlyMap<string, string>): GraphRow {
  switch (row.entityType) {
    case "product":
      return { identifier: row.identifier, name: row.name, status: row.status, summary: row.summary };
    case "milestone":
      return { identifier: row.identifier, name: row.name, status: row.status, criterion: row.criterion };
    case "person":
      return { uid: row.uid, name: row.name, role: row.role, responsibility: row.responsibility };
    case "defect":
      return {
        identifier: row.identifier,
        name: row.name,
        severity: row.severity,
        status: row.status,
        steps: row.steps,
        expected: row.expected,
        actual: row.actual,
      };
    case "task":
      return {
        id: row.id,
        title: row.title,
        causeId: ids.get(row.causeId) ?? row.causeId,
        status: row.status,
        priority: row.priority,
        assignee: row.assignee,
        summary: row.summary,
      };
  }
}

async function resolveExistingNode(seed: Seed, row: WorkspaceEntity): Promise<string | undefined> {
  switch (row.entityType) {
    case "task": {
      const page = await seed.rt.backend.read(seed.scope, { ids: [`node:${row.id}`] }, seed.signal);
      return page.items.some((item) => {
        const entry = decodeGraphReadRow(item);
        return entry?.fact.kind === "node" && entry.fact.value.id === row.id;
      })
        ? row.id
        : undefined;
    }
    case "product":
      return readMaybeId(await RESOLVE_OPS.product.call(seed.invoker, { identifier: row.identifier }));
    case "milestone":
      return readMaybeId(await RESOLVE_OPS.milestone.call(seed.invoker, { identifier: row.identifier }));
    case "defect":
      return readMaybeId(await RESOLVE_OPS.defect.call(seed.invoker, { name: row.name }));
    case "person":
      return readMaybeId(await RESOLVE_OPS.person.call(seed.invoker, { uid: row.uid }));
  }
}
const readMaybeId = (found: GraphRow | null) => (found ? readCreatedId(found) : undefined);

async function hasExistingEdge(seed: Seed, edge: WorkspaceEdge, fromId: string, toId: string): Promise<boolean> {
  const res = await GET_OPS[edge.relationKey].call(seed.invoker, { id: fromId });
  const outgoing = res["outgoing"];
  if (!Array.isArray(outgoing)) return false;
  return outgoing.some((raw) => {
    const item = graphRow.safeParse(raw).data;
    return (
      item?.["relationType"] === edge.relationType &&
      item["fromId"] === fromId &&
      item["toId"] === toId &&
      item["active"] !== false
    );
  });
}

async function seedDataset(seed: Seed) {
  const { entities, edges } = buildSeedDataset(seed.relations);
  const ids = new Map<string, string>();
  let createdNodes = 0;
  let createdEdges = 0;
  for (const row of entities) {
    const existing = await resolveExistingNode(seed, row);
    if (existing) {
      ids.set(row.id, existing);
      continue;
    }
    const created = readCreatedId(await write(seed, CREATE_OPS[row.entityType], row.id, createPayload(row, ids)));
    ids.set(row.id, created);
    createdNodes++;
  }
  for (const edge of edges) {
    const fromId = ids.get(edge.fromId);
    const toId = ids.get(edge.toId);
    if (!fromId || !toId) throw new Error("Missing seed endpoint");
    if (await hasExistingEdge(seed, edge, fromId, toId)) continue;
    const key = `${edge.relationType}:${fromId}:${toId}`;
    await write(seed, LINK_OPS[edge.relationKey], key, {
      relationType: edge.relationType,
      fromId,
      toId,
      note: edge.note,
    });
    createdEdges++;
  }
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
    rt,
    scope,
    signal,
    invoker: { invoke: (name, input) => call(name, input, signal) },
    relations: rt.relations,
    requestId,
    writes: 0,
  };
  try {
    return { outcome: "committed", value: await seedDataset(seed) };
  } catch (error) {
    if (seed.writes > 0) return { outcome: "unknown" };
    const outcome = error instanceof Error ? outcomes.get(error) : undefined;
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
