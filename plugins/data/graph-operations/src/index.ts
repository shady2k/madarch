import {
  EvidenceReferenceError,
  resolveEvidenceInput,
  writtenEntity,
  type LocalEntities,
} from "./evidence-references.ts";
import type { Plugin, PluginContext, ServiceToken } from "@madarch/plugin-api";
import {
  GRAPH_MAX_LIMIT,
  graph,
  type ApplyOutcome,
  type Change,
  type Graph,
  type Query,
  type Scope,
} from "@madarch/contract-graph";
import {
  operationWriteTransaction,
  PublicOperationError,
  readOperationErrorCode,
  readOperationValidationIssues,
  withRollbackValidation,
  type OperationValidationIssue,
  type OperationContext,
  type OperationProvider,
  type OperationSpec,
} from "@madarch/contract-operations";
import { z } from "zod";
import { writeOperation } from "./write.ts";
import { typesOperation } from "./types.ts";
import { CursorStore, type CursorChange } from "./cursors.ts";
import { findNode, progressiveReads, snapshotOf, type Lookup } from "@madarch/graph-query";
import {
  evidenceBatchSchema,
  countsSchema,
  makeApplySchema,
  nodesSchema,
  readSchema,
} from "./graph-operations.operation-schemas.ts";
import { createEventsOperationsPlugin, type EventCatalogItem, type TranslationHost } from "./events.ts";
const isoOffset = z.iso.datetime({ offset: true });
type ReadInput = { ids?: readonly string[]; idPrefix?: string; cursor?: string; limit?: number; asOf?: string };
const validateRead = (raw: unknown): boolean => {
  const { asOf } = raw as ReadInput;
  return asOf === undefined || isoOffset.safeParse(asOf).success;
};
export const graphOperations: ServiceToken<OperationProvider> = { name: "graph.operations", version: "1.0.0" };
interface GraphOperationsOptions {
  readonly resolveScope: (c: OperationContext) => Scope;
  readonly onAccessChange: (listener: (change?: CursorChange) => void) => () => void;
  readonly atomicWrites?: boolean;
  readonly allowedKinds?: readonly string[];
  readonly maxCursors?: number;
  readonly mode?: "graph" | "events";
  readonly translation?: ServiceToken<TranslationHost>;
  readonly ownerPrefixes?: readonly string[];
  readonly evidenceReferenceFields?: (entityType: string) => readonly string[];
  readonly evidenceEntityHref?: (entity: { id: string; entityType: string }) => string | undefined;
  readonly eventCatalog?: () => readonly EventCatalogItem[];
}
interface OpRuntime {
  readonly backend: Graph;
  readonly cursors: CursorStore;
  readonly searchCursors: CursorStore;
  readonly resolveScope: (c: OperationContext) => Scope;
  readonly lifecycle: AbortSignal;
  readonly writeOwners: ReadonlySet<string>;
  readonly evidenceReferenceFields?: GraphOperationsOptions["evidenceReferenceFields"];
  readonly evidenceEntityHref?: GraphOperationsOptions["evidenceEntityHref"];
}
const APPLY_OUTCOMES = new Set<string>(["rolled_back", "committed", "unknown"]);
const extractOutcome = (value: unknown): ApplyOutcome => {
  const o = value as Partial<ApplyOutcome> | null;
  return o?.outcome && Object.hasOwn(o, "outcome") && APPLY_OUTCOMES.has(o.outcome)
    ? Object.freeze({ outcome: o.outcome })
    : Object.freeze({ outcome: "unknown" });
};
function readAccess(rt: OpRuntime, context: OperationContext) {
  const signal = AbortSignal.any([rt.lifecycle, context.signal]);
  signal.throwIfAborted();
  const scope = rt.resolveScope(context);
  if (!scope.graphId || !scope.subject || !scope.revision) throw new Error("Forbidden");
  return { scope, signal };
}
const isNodeFact = (item: unknown) => (item as { kind?: unknown } | null)?.kind === "node";
async function readAllItems(backend: Graph, scope: Scope, query: Query, signal: AbortSignal) {
  const items: unknown[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await backend.read(
      scope,
      { ...query, limit: GRAPH_MAX_LIMIT, ...(cursor === undefined ? {} : { cursor }) },
      signal,
    );
    signal.throwIfAborted();
    for (const item of page.items) items.push(item);
    if (page.cursor !== undefined) {
      if (seen.has(page.cursor)) throw new Error("Incomplete graph snapshot");
      seen.add(page.cursor);
    }
    cursor = page.cursor;
  } while (cursor !== undefined);
  return items;
}
function countVisible(items: readonly unknown[], types: readonly string[]) {
  const ids = new Map(types.map((t) => [t, new Set<string>()]));
  for (const item of items.filter(isNodeFact)) {
    const f = item as { kind?: string; value?: { entityType?: string; id?: unknown } } | null;
    if (f?.value?.entityType && typeof f.value.id === "string") ids.get(f.value.entityType)?.add(f.value.id);
  }
  return new Map([...ids].map(([t, m]) => [t, m.size]));
}
async function countSnapshot(
  backend: Graph,
  scope: Scope,
  types: readonly string[],
  at: number,
  signal: AbortSignal,
  withRevision?: boolean,
) {
  if (withRevision) {
    const snapshot = await backend.countNodesWithRevision?.(scope, types, at, signal);
    if (!snapshot) throw new Error("Versioned graph counts unavailable");
    return { totals: snapshot.counts, revision: snapshot.revision };
  }
  const totals =
    (await backend.countNodes?.(scope, types, at, signal)) ??
    countVisible(await readAllItems(backend, scope, { asOf: new Date(at).toISOString() }, signal), types);
  return { totals };
}
const buildCountsOp = (rt: OpRuntime): OperationSpec => ({
  name: "graph.counts",
  description: "Count visible graph nodes for readable collections",
  locales: { en: { title: "Count records" }, ru: { title: "Подсчёт записей" } },
  permission: "graph.read",
  mode: "read",
  inputSchema: countsSchema,
  inputDescription:
    "Object with a required collections array of up to 256 operation names ending in .list; [] returns {}",
  inputExample: { collections: ["task.list"] },
  async handler(raw, context) {
    const { scope, signal } = readAccess(rt, context);
    const readable = (ns: readonly string[]) =>
      (context.describeWorkspaceReads?.(ns) ?? []).filter((op) => op.collection).map((op) => op.name);
    const { collections, withRevision } = raw as { collections: string[]; withRevision?: boolean };
    const names = readable([...new Set(collections)]);
    if (!names.length && !withRevision) return {};
    const [types, at] = [names.map((n) => n.slice(0, -5)), Date.now()];
    const { totals, revision } = await countSnapshot(rt.backend, scope, types, at, signal, withRevision);
    signal.throwIfAborted();
    const counts = Object.fromEntries(readable(names).map((n) => [n, totals.get(n.slice(0, -5)) ?? 0]));
    return revision === undefined ? counts : { revision, counts };
  },
});
const nodeTitle = (v: Record<string, unknown>, id: string): string => {
  for (const key of ["title", "name", "path"]) {
    const val = v[key];
    if (typeof val === "string" && val.trim()) return val;
  }
  return id;
};
function nodeSummary(item: unknown) {
  if (!isNodeFact(item)) return;
  const value = (item as { value?: Record<string, unknown> }).value;
  if (!value) return;
  const { id, entityType } = value;
  if (typeof id !== "string" || typeof entityType !== "string") return;
  return { id, entityType, title: nodeTitle(value, id) };
}
function nodeSummaries(items: readonly unknown[], readable: ReadonlySet<string> | undefined) {
  const out = new Map<string, NonNullable<ReturnType<typeof nodeSummary>>>();
  for (const item of items) {
    const summary = nodeSummary(item);
    if (summary && (!readable || readable.has(summary.entityType))) out.set(summary.id, summary);
  }
  return Object.fromEntries(out);
}
const buildNodesOp = (rt: OpRuntime): OperationSpec => ({
  name: "graph.nodes",
  description: "Read metadata (id, entityType, title) for up to 200 visible graph nodes by id",
  locales: { en: { title: "Read node summaries" }, ru: { title: "Чтение сводок узлов" } },
  permission: "graph.read",
  mode: "read",
  inputSchema: nodesSchema,
  inputDescription: "Object with a required ids array of up to 200 node ids; [] returns {}",
  inputExample: { ids: [] },
  async handler(raw, context) {
    const { scope, signal } = readAccess(rt, context);
    const ids = [...new Set((raw as { ids: string[] }).ids)];
    if (!ids.length) return {};
    const types = context.principal.types;
    const allowAll = !types || types.includes("*");
    const page = await rt.backend.read(scope, { ids: ids.map((id) => `node:${id}`) }, signal);
    signal.throwIfAborted();
    return nodeSummaries(page.items, allowAll ? undefined : new Set(types));
  },
});
const buildReadOp = (rt: OpRuntime): OperationSpec =>
  Object.freeze({
    name: "graph.read",
    description: "Read a scoped page from the bound graph",
    locales: { en: { title: "Read graph" }, ru: { title: "Чтение графа" } },
    permission: "graph.read",
    inputSchema: readSchema,
    validate: validateRead,
    mode: "read" as const,
    handler: async (raw: unknown, context: OperationContext) => {
      const { scope, signal } = readAccess(rt, context);
      const { ids, idPrefix, cursor, limit, asOf } = raw as ReadInput;
      const rawQ = {
        ...(ids && { ids }),
        ...(idPrefix && { idPrefix }),
        ...(cursor && { cursor }),
        ...(limit && { limit }),
        ...(asOf && { asOf }),
      };
      const q = rt.cursors.resolve(rawQ, scope);
      signal.throwIfAborted();
      const page = await rt.backend.read(scope, q, signal);
      signal.throwIfAborted();
      return rt.cursors.save(page, scope, signal);
    },
  });
type ApplyInput = {
  requestId: string;
  changes: readonly (
    | { kind: "support"; value: { id: string; fact: unknown; validFrom: string } }
    | { kind: "revoke"; value: { id: string; revokedAt: string } }
  )[];
};
const buildApplyOp = (rt: OpRuntime, applySchema: ReturnType<typeof makeApplySchema>): OperationSpec =>
  Object.freeze({
    name: "graph.apply",
    description: "Apply an idempotent batch of changes to the bound graph",
    locales: { en: { title: "Apply graph changes" }, ru: { title: "Применение изменений графа" } },
    permission: "graph.apply",
    inputSchema: applySchema,
    validate: (raw: unknown) =>
      (raw as ApplyInput).changes.every(
        (change) =>
          isoOffset.safeParse(change.kind === "support" ? change.value.validFrom : change.value.revokedAt).success,
      ),
    mode: "write" as const,
    handler: async (raw: unknown, context: OperationContext): Promise<ApplyOutcome> => {
      const { scope, signal } = readAccess(rt, context);
      const parsed = raw as ApplyInput;
      signal.throwIfAborted();
      const changes: readonly Change[] = parsed.changes.map(({ kind, value }) => ({ kind, value }));
      return rt.backend.apply(scope, parsed.requestId, changes, signal).catch(extractOutcome);
    },
  });
type EvidenceWrite = { operation: string; input: unknown; label?: string };
type EvidenceBatch = { writes: readonly EvidenceWrite[] };
type EvidenceFailure = {
  code: string;
  reason?: ApplyOutcome["reason"];
  gaps?: ApplyOutcome["gaps"];
  conflict?: ApplyOutcome["conflict"];
  issues?: readonly OperationValidationIssue[];
};
type EvidenceWriteResult = { failure: EvidenceFailure } | { entity: ReturnType<typeof writtenEntity> };
function evidenceRollback(code: string, result?: ApplyOutcome): EvidenceFailure {
  const { reason, gaps, conflict } = result ?? {};
  return { code, ...(reason && { reason }), ...(gaps && { gaps }), ...(conflict && { conflict }) };
}
function evidenceWriteResult(result: unknown, label: string | undefined, owner: string): EvidenceWriteResult {
  const { outcome } = extractOutcome(result);
  if (outcome !== "committed") return { failure: evidenceRollback(outcome, result as ApplyOutcome | undefined) };
  if (label === undefined) return { entity: undefined };
  const entity = writtenEntity(result);
  return entity?.entityType === owner ? { entity } : { failure: { code: "local_label_requires_entity" } };
}

function evidenceFailure(error: unknown): EvidenceFailure {
  if (error instanceof EvidenceReferenceError) return { code: error.code };
  const code = error instanceof PublicOperationError ? readOperationErrorCode(error) : undefined;
  const issues = code === "validation" ? readOperationValidationIssues(error) : undefined;
  return { code: code ?? "operation_failed", ...(issues && { issues }) };
}

async function runEvidenceWrite(
  rt: OpRuntime,
  invoke: NonNullable<OperationContext["invoke"]>,
  { operation, input, label }: EvidenceWrite,
  signal: AbortSignal,
  entities: LocalEntities,
): Promise<EvidenceWriteResult> {
  const owner = operation.split(".", 1)[0];
  if (!owner || !rt.writeOwners.has(owner)) return { failure: { code: "outside_batch" } };
  if (label !== undefined && entities.has(label)) return { failure: { code: "duplicate_local_label" } };
  try {
    const resolved = resolveEvidenceInput(input, entities, rt.evidenceReferenceFields?.(owner) ?? []);
    return evidenceWriteResult(await invoke(operation, resolved, signal), label, owner);
  } catch (error) {
    return { failure: evidenceFailure(error) };
  }
}

const evidenceDiagnostics = {
  unverified_evidence: ["The write requires verified evidence.", "Attach verified evidence to the write."],
  stale_fragment_digest: ["The evidence fragment has changed.", "Refresh the evidence and retry."],
  outside_batch: ["This operation is unavailable in the batch.", "Use a supported write operation."],
  duplicate_local_label: ["A local label is repeated.", "Use a unique label for each write."],
  local_label_requires_entity: ["The labeled write did not return an entity.", "Label a write that returns an entity."],
  invalid_local_reference: ["A local reference is invalid.", "Check the local reference syntax."],
  unresolved_local_reference: ["A local reference could not be resolved.", "Refer to a label from an earlier write."],
  local_reference_type_mismatch: [
    "A local reference points to a different entity type.",
    "Use a label of the required type.",
  ],
  validation: ["The write input failed validation.", "Check the input against the operation schema."],
} as const;

function evidenceDiagnostic(failure: { index: number } & EvidenceFailure): OperationValidationIssue | undefined {
  const code = failure.code === "rolled_back" ? (failure.gaps?.[0]?.code ?? failure.reason) : failure.code;
  if (!code || !Object.hasOwn(evidenceDiagnostics, code)) return undefined;
  const [message, fix] = evidenceDiagnostics[code as keyof typeof evidenceDiagnostics];
  return { path: `writes[${String(failure.index)}]`, code, message, fix };
}

function evidenceResult(
  result: ApplyOutcome,
  entities: LocalEntities,
  failure?: { index: number; operation: string } & EvidenceFailure,
  hrefFor?: GraphOperationsOptions["evidenceEntityHref"],
) {
  if (result.outcome === "rolled_back" && failure) {
    const rolledBack = { ...result, failure };
    const issue = evidenceDiagnostic(failure);
    return issue ? withRollbackValidation(rolledBack, issue) : rolledBack;
  }
  if (result.outcome === "committed" && entities.size)
    return {
      ...result,
      entities: Object.fromEntries(
        [...entities].map(([label, entity]) => {
          const href = hrefFor?.(entity);
          return [label, href ? { ...entity, href } : entity];
        }),
      ),
    };
  return result;
}

const buildEvidenceBatchOp = (rt: OpRuntime): OperationSpec => ({
  name: "graph.apply-evidence",
  description: "Apply typed evidence-backed writes in dependency order in one graph transaction",
  locales: { en: { title: "Apply evidence-backed writes" }, ru: { title: "Записать факты с основаниями" } },
  permission: "graph.read",
  inputSchema: evidenceBatchSchema,
  inputDescription:
    "Ordered typed writes. Give an entity write a unique label, then reference it in a later ID field with @local:<label>:<entityType> (for example, " +
    "@local:proof:statement in grounded-in fromId and subsequent evidence fields). Labels are returned with their real IDs and types after commit.",
  mode: "write",
  async handler(raw, context) {
    const { scope, signal } = readAccess(rt, context);
    const atomic = rt.backend.atomic?.bind(rt.backend);
    const { invoke, audit } = context;
    if (!atomic || !invoke || audit?.actor.kind !== "agent")
      throw new PublicOperationError("evidence_batch_access_denied");
    const entities = new Map<string, NonNullable<ReturnType<typeof writtenEntity>>>();
    let failure: ({ index: number; operation: string } & EvidenceFailure) | undefined;
    const result = await atomic(scope, signal, async () => {
      for (const [index, write] of (raw as EvidenceBatch).writes.entries()) {
        const step = await runEvidenceWrite(rt, invoke, write, signal, entities);
        if ("failure" in step) {
          failure = { index, operation: write.operation, ...step.failure };
          throw new Error("Evidence-backed write rejected");
        }
        if (write.label !== undefined && step.entity) entities.set(write.label, step.entity);
      }
    });
    return evidenceResult(result, entities, failure, rt.evidenceEntityHref);
  },
});

function wireRuntime(backend: Graph, options: GraphOperationsOptions, max: number) {
  const [lifecycle, cursors, searchCursors] = [new AbortController(), new CursorStore(max), new CursorStore(max)];
  const unlisten = options.onAccessChange((c) => {
    cursors.invalidate(c);
    searchCursors.invalidate(c);
  });
  if (typeof unlisten !== "function") throw new Error("Invalid onAccessChange unsubscribe");
  const stop = () => {
    lifecycle.abort(new Error("Graph operations stopped"));
    unlisten();
    cursors.stop();
    searchCursors.stop();
  };
  const runtime = {
    backend,
    cursors,
    searchCursors,
    resolveScope: options.resolveScope,
    lifecycle: lifecycle.signal,
    writeOwners: new Set(options.ownerPrefixes),
    evidenceReferenceFields: options.evidenceReferenceFields,
    evidenceEntityHref: options.evidenceEntityHref,
  };
  return { runtime, stop };
}
type Snapshot = ReturnType<typeof snapshotOf>;
type ReadSnapshot = (query: Query, withEdges?: boolean) => Promise<Snapshot>;
async function resolveNodes(ids: readonly string[], read: ReadSnapshot) {
  if (!ids.length) return snapshotOf([]);
  const snapshot = await read({ ids: ids.map((id) => `node:${id}`) });
  const missing = [...new Set(ids)].filter((id) => !snapshot.nodes.has(id));
  for (const id of missing) {
    const direct = await read({ nodeFields: [{ field: "id", value: id }] });
    const node = direct.nodes.get(id);
    if (node) {
      snapshot.nodes.set(id, node);
      continue;
    }
    for (const field of ["key", "identifier"]) {
      const aliases = await read({ nodeFields: [{ field, value: id }] });
      for (const [key, alias] of aliases.nodes) snapshot.nodes.set(key, alias);
    }
  }
  return snapshot;
}
function edgeTarget(fields: Readonly<Record<string, unknown>>, id: string, direction: Lookup["direction"]) {
  if (id === fields.fromId && direction !== "in") return String(fields.toId);
  if (id === fields.toId && direction !== "out") return String(fields.fromId);
  return undefined;
}
async function expandFrontier(
  snapshot: Snapshot,
  frontier: readonly string[],
  direction: Lookup["direction"],
  read: ReadSnapshot,
) {
  const next = new Set<string>();
  for (const id of frontier) {
    const { edges } = await read({ edgeEndpointId: id }, true);
    for (const [key, edge] of edges) {
      const target = edgeTarget(edge.fields, id, direction);
      if (target === undefined) continue;
      snapshot.edges.set(key, edge);
      next.add(target);
    }
  }
  const ids = [...next].filter((id) => !snapshot.nodes.has(id));
  const nodes = await resolveNodes(ids, read);
  for (const [id, node] of nodes.nodes) {
    if (next.has(id)) snapshot.nodes.set(id, node);
  }
  return next;
}
async function expandLookup(snapshot: Snapshot, lookup: Lookup, read: ReadSnapshot) {
  if (!lookup.depth) return;
  const node = findNode(snapshot, lookup.ids[0] ?? "");
  if (!node) return;
  const visited = new Set<string>();
  let frontier = [String(node.fields.id)];
  for (let depth = 0; depth < lookup.depth && frontier.length; depth++) {
    for (const id of frontier) visited.add(id);
    const next = await expandFrontier(snapshot, frontier, lookup.direction, read);
    frontier = [...next].filter((id) => !visited.has(id) && snapshot.nodes.has(id));
  }
}
function graphReadTypes(context: OperationContext) {
  const types = context.principal.types;
  if (types === undefined) return;
  // Client grants carry registered kinds, while graph facts carry entity prefixes.
  return [...(context.visibleEntitySchemas?.().keys() ?? [])];
}
function snapshotLoader(rt: ReturnType<typeof wireRuntime>["runtime"]) {
  return async (context: OperationContext, lookup?: Lookup) => {
    const { scope, signal } = readAccess(rt, context);
    const asOf = new Date().toISOString();
    const types = graphReadTypes(context);
    const read: ReadSnapshot = async (query, withEdges) =>
      snapshotOf(
        await readAllItems(rt.backend, scope, { ...query, asOf, includeJustifications: true }, signal),
        withEdges ? undefined : types,
      );
    const snapshot = lookup ? await resolveNodes(lookup.ids, read) : await read({});
    if (lookup) await expandLookup(snapshot, lookup, read);
    if (types && !types.includes("*")) {
      for (const [id, { fields }] of snapshot.edges) {
        if (!snapshot.nodes.has(String(fields.fromId)) || !snapshot.nodes.has(String(fields.toId)))
          snapshot.edges.delete(id);
      }
    }
    return { snapshot, scope, signal };
  };
}
const writeOperations = (rt: OpRuntime, atomicWrites: boolean | undefined) =>
  atomicWrites
    ? [
        buildEvidenceBatchOp(rt),
        writeOperation(rt.backend, (context) => readAccess(rt, context), rt.evidenceReferenceFields),
      ]
    : [];
function setupGraphOperations(
  ctx: PluginContext,
  options: GraphOperationsOptions,
  applySchema: ReturnType<typeof makeApplySchema>,
  maxCursors: number,
) {
  const backend = ctx.get(graph);
  if (!backend) throw new Error("Missing graph");
  if (options.atomicWrites) {
    const run = backend.atomic?.bind(backend);
    if (!run) throw new Error("Missing graph write transaction");
    ctx.provide(operationWriteTransaction, { run });
  }
  const { runtime: rt, stop } = wireRuntime(backend, options, maxCursors);
  ctx.effect(() => stop);
  const reads = progressiveReads(snapshotLoader(rt), rt.searchCursors, {
    access: (context) => readAccess(rt, context),
    ...(backend.digestFragments && { digestFragments: backend.digestFragments.bind(backend) }),
    observe: async (context) => {
      const { scope, signal } = readAccess(rt, context);
      return rt.backend.observe?.(scope, graphReadTypes(context), signal);
    },
    search: async (context, query) => {
      const { scope, signal } = readAccess(rt, context);
      const allowed = graphReadTypes(context);
      return rt.backend.search?.(scope, { ...query, ...(allowed === undefined ? {} : { allowed }) }, signal);
    },
  });
  const ops = Object.freeze([
    buildReadOp(rt),
    buildCountsOp(rt),
    buildNodesOp(rt),
    buildApplyOp(rt, applySchema),
    ...writeOperations(rt, options.atomicWrites),
    ...reads,
    typesOperation,
  ]);
  ctx.provide(graphOperations, Object.freeze({ owner: "graph-operations", prefix: "graph", operations: ops }));
}
export function createGraphOperations(options: GraphOperationsOptions): Plugin {
  if (options.mode === "events")
    return createEventsOperationsPlugin(
      options.resolveScope,
      options.translation,
      options.ownerPrefixes,
      options.eventCatalog,
    );
  if (typeof options.onAccessChange !== "function") throw new Error("Missing onAccessChange subscription");
  const applySchema = makeApplySchema(options.allowedKinds);
  const maxCursors = options.maxCursors ?? 1024;
  return {
    manifest: {
      version: "0.1.0",
      id: "graph-operations",
      requires: [graph],
      provides: options.atomicWrites ? [graphOperations, operationWriteTransaction] : [graphOperations],
    },
    setup: (ctx) => {
      setupGraphOperations(ctx, options, applySchema, maxCursors);
    },
  };
}
export { progressiveReadToolSchemas } from "@madarch/graph-query";
