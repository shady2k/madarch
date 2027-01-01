import { defineOperation, type Operations } from "@madarch/contract-operations";
import { z } from "zod";
import type { NodeListRelation, NodeListSort } from "./index.ts";
import { graphObservation, type GraphObservation } from "./graph-observation.ts";
import { graphValue, type GraphValue } from "./graph-values.ts";
import { results } from "./operation-results.ts";

type Scalar = string | number | boolean | null;
type Direction = "in" | "out" | "both";
export type TypesInput =
  | { readonly type?: string; readonly query?: never }
  | { readonly query?: string; readonly type?: never };
type SearchFilter =
  | { readonly op: "and" | "or"; readonly items: readonly SearchFilter[] }
  | {
      readonly op: "eq" | "neq" | "in" | "contains" | "is-empty" | "not-empty";
      readonly field: string;
      readonly value?: Scalar | readonly Scalar[];
    };
export interface SearchInput {
  readonly query?: string;
  readonly type?: string;
  readonly path?: string;
  readonly fields?: Readonly<Record<string, Scalar>>;
  readonly limit?: number;
  readonly cursor?: string;
  readonly offset?: number;
  readonly sort?: NodeListSort;
  readonly relations?: readonly NodeListRelation[];
  readonly filter?: SearchFilter;
}
export interface ShowInput {
  readonly id: string;
  readonly include?: readonly ("fields" | "edges" | "backlinks" | "evidence")[];
  readonly direction?: Direction;
  readonly depth?: number;
  readonly limit?: number;
}
export interface TextInput {
  readonly id: string;
  readonly field?: string;
  readonly lineStart?: number;
  readonly lineEnd?: number;
  readonly columnStart?: number;
}
const readId = z.string().min(1);
export const graphSchemaInput = z.strictObject({});
export const graphTypesInput = z.union([
  z.strictObject({ type: readId }),
  z.strictObject({ query: readId }),
  z.strictObject({}),
]);
export const graphTypesResult = results.types;
export const GRAPH_READ_MAX_IDS = 200;
export const GRAPH_READ_MAX_REQUEST_LIMIT = 1000;
export const graphReadInput = z.strictObject({
  ids: readId.array().max(GRAPH_READ_MAX_IDS).optional(),
  idPrefix: readId.optional(),
  cursor: readId.optional(),
  limit: z.int().positive().max(GRAPH_READ_MAX_REQUEST_LIMIT).optional(),
  asOf: z.iso.datetime({ offset: true }).optional(),
});
export type ReadInput = z.infer<typeof graphReadInput>;
export const graphReadResult = z.object({ items: graphValue.array(), cursor: readId.optional() });
type ReadResult = z.infer<typeof graphReadResult>;

const timestamp = z.iso.datetime({ offset: true });
const support = z.strictObject({
  kind: z.literal("support"),
  value: z.strictObject({ id: readId, fact: z.json(), validFrom: timestamp }),
});
const revoke = z.strictObject({
  kind: z.literal("revoke"),
  value: z.strictObject({ id: readId, revokedAt: timestamp }),
});
export const graphApplyInput = z.strictObject({
  requestId: readId,
  changes: z.discriminatedUnion("kind", [support, revoke]).array(),
});
export interface ApplyInput {
  readonly requestId: string;
  readonly changes: readonly (
    | { readonly kind: "support"; readonly value: { id: string; fact: GraphValue; validFrom: string } }
    | z.infer<typeof revoke>
  )[];
}
export const graphApplyResult = z
  .object({ outcome: z.enum(["rolled_back", "committed", "unknown"]) })
  .catchall(graphValue.optional());
export type ApplyResult = z.infer<typeof graphApplyResult>;

export interface BatchInput {
  readonly ids: readonly string[];
  readonly fields?: readonly string[] | undefined;
}
export const MAX_BATCH_ITEMS = 100;
export const graphBatchInput = z.strictObject({
  ids: readId.array().min(1).max(MAX_BATCH_ITEMS),
  fields: readId.array().max(MAX_BATCH_ITEMS).optional(),
});
export const graphBatchResult = results.batch;
export type BatchResult = z.infer<typeof graphBatchResult>;

const positiveInt = z.int().positive();
export const graphShowInput = z.strictObject({
  id: readId,
  include: z.enum(["fields", "edges", "backlinks", "evidence"]).array().optional(),
  direction: z.enum(["in", "out", "both"]).optional(),
  depth: positiveInt.max(3).optional(),
  limit: positiveInt.max(100).optional(),
});
export const graphTextInput = z
  .strictObject({
    id: readId,
    field: readId.optional(),
    lineStart: positiveInt.optional(),
    lineEnd: positiveInt.optional(),
    columnStart: positiveInt.optional(),
  })
  .refine(({ lineStart, lineEnd }) => lineEnd === undefined || lineEnd >= (lineStart ?? 1), {
    path: ["lineEnd"],
    message: "End must not precede start",
  });

export interface NeighborsInput {
  readonly id: string;
  readonly direction?: Direction;
  readonly relationTypes?: readonly string[];
  readonly nodeTypes?: readonly string[];
  readonly limit?: number;
  readonly cursor?: string;
  readonly evidence?: boolean;
}
export interface ImpactInput {
  readonly id: string;
  readonly to?: string;
  readonly direction?: "dependents" | "dependencies" | "both";
  readonly depth?: number;
  readonly edgeTypes?: readonly string[];
  readonly entityTypes?: readonly string[];
  readonly limit?: number;
  readonly cursor?: string;
}

export const GRAPH_TRAVERSAL_MAX_FILTER_ITEMS = 100;
export const GRAPH_IMPACT_MAX_DEPTH = 20;
export const GRAPH_TRAVERSAL_MAX_LIMIT = 100;
const traversalTypes = readId.array().max(GRAPH_TRAVERSAL_MAX_FILTER_ITEMS);
const traversalLimit = positiveInt.max(GRAPH_TRAVERSAL_MAX_LIMIT);
export const graphNeighborsInput = z.strictObject({
  id: readId,
  direction: z.enum(["in", "out", "both"]).optional(),
  relationTypes: traversalTypes.optional(),
  nodeTypes: traversalTypes.optional(),
  limit: traversalLimit.optional(),
  cursor: readId.optional(),
  evidence: z.boolean().optional(),
});
export const graphImpactInput = z.strictObject({
  id: readId,
  to: readId.optional(),
  direction: z.enum(["dependents", "dependencies", "both"]).optional(),
  depth: positiveInt.max(GRAPH_IMPACT_MAX_DEPTH).optional(),
  edgeTypes: traversalTypes.optional(),
  entityTypes: traversalTypes.optional(),
  limit: traversalLimit.optional(),
  cursor: readId.optional(),
});

type WriteTarget = { readonly id: string; readonly expectedVersion?: number };
type JsonObject = Readonly<Record<string, z.infer<ReturnType<typeof z.json>>>>;
type WriteAction =
  | { readonly action: "create"; readonly input: JsonObject }
  | { readonly action: "update"; readonly input: WriteTarget & { readonly patch: JsonObject } }
  | { readonly action: "relation.link" | "relation.unlink" | "confirm"; readonly input: JsonObject };
export interface WriteInput {
  readonly key: string;
  readonly dryRun?: boolean;
  readonly writes: readonly (WriteAction & {
    readonly type: string;
    readonly label?: string;
    readonly fragments?: readonly { readonly field: string; readonly id: string; readonly digest: string }[];
    readonly binding?: { readonly target: string; readonly field: string; readonly id: string };
  })[];
}

export const GRAPH_WRITE_LIMITS = Object.freeze({ key: 128, writes: 100, fragments: 100 });
export const GRAPH_WRITE_PATTERNS = Object.freeze({
  key: /\S/,
  type: /^[a-z][a-z0-9-]*$/,
  label: /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/,
  digest: /^[a-f0-9]{64}$/,
});
export const GRAPH_WRITE_ACTIONS = ["create", "update", "relation.link", "relation.unlink", "confirm"] as const;
const graphWriteEntry = z.strictObject({
  type: z.string().regex(GRAPH_WRITE_PATTERNS.type),
  action: z.enum(GRAPH_WRITE_ACTIONS),
  input: z.json(),
  label: z.string().regex(GRAPH_WRITE_PATTERNS.label).optional(),
  fragments: z
    .strictObject({ field: readId, id: readId, digest: z.string().regex(GRAPH_WRITE_PATTERNS.digest) })
    .array()
    .max(GRAPH_WRITE_LIMITS.fragments)
    .readonly()
    .optional(),
  binding: z.strictObject({ target: readId, field: readId, id: readId }).optional(),
});
const writeHeader = {
  key: readId
    .regex(GRAPH_WRITE_PATTERNS.key)
    // JSON Schema maxLength counts Unicode code points, not UTF-16 code units.
    .refine((key) => Array.from(key).length <= GRAPH_WRITE_LIMITS.key, "Write key is too long"),
  dryRun: z.boolean().optional(),
};
const sourceId = readId.refine((id) => !id.startsWith("@local:"), "Expected an existing source ID");
const writeGrounding = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("quote"), text: readId, author: readId, context: readId }),
  z.strictObject({ kind: z.literal("quote-ref"), id: sourceId }),
  z.strictObject({
    kind: z.literal("citation"),
    id: sourceId,
    source: readId,
    path: readId,
    commitSha: readId,
    lineStart: z.int().positive(),
    lineEnd: z.int().positive(),
    digest: z.string().regex(GRAPH_WRITE_PATTERNS.digest),
  }),
]);
const groundedWrite = z.strictObject({
  ...writeHeader,
  create: z.strictObject({
    type: z.string().regex(GRAPH_WRITE_PATTERNS.type),
    input: z.record(z.string(), z.json()),
    grounding: writeGrounding,
    field: readId.optional(),
    language: readId.optional(),
  }),
});
export const graphWriteInput = z.union([
  z.strictObject({ ...writeHeader, writes: graphWriteEntry.array().min(1).max(GRAPH_WRITE_LIMITS.writes).readonly() }),
  groundedWrite,
]);
export type GroundedWriteInput = z.infer<typeof groundedWrite>;
export type GraphWriteEnvelope = z.infer<typeof graphWriteInput>;
export type GraphWriteReceipt = z.infer<typeof results.write>;

export const graphNodesInput = z.strictObject({ ids: readId.array().max(GRAPH_READ_MAX_IDS) });
interface NodesInput {
  readonly ids: readonly string[];
}
const nodesOutput = z.record(readId, z.object({ id: readId, entityType: z.string(), title: z.string() }));

export const GRAPH_COUNTS_MAX_COLLECTIONS = 256;
export const graphCountsInput = z.strictObject({
  collections: readId.array().max(GRAPH_COUNTS_MAX_COLLECTIONS),
  withRevision: z.boolean().optional(),
});

export interface CountsInput {
  readonly collections: readonly string[];
  readonly withRevision?: boolean | undefined;
}

const counts = z.record(z.string(), z.int().nonnegative());
export const graphCountsResult = z.union([counts, z.object({ revision: z.string(), counts })]);

export const EVENT_LIST_CATEGORIES = ["changes", "runs", "errors", "technical", "all"] as const;
export const EVENT_LIST_OUTCOMES = ["success", "error", "in-progress"] as const;
export const EVENT_LIST_LIMIT = 200;
export const EVENT_SEARCH_LIMIT = 200;
export const EVENT_LIST_CURSOR = /^[0-9]{1,19}$/;
export const EVENT_LIST_SNAPSHOT = /^[0-9]+:[0-9]+:(?:[0-9]+(?:,[0-9]+)*)?$/;
const eventDate = z.iso.datetime({ offset: true }).refine((value) => Number.isFinite(Date.parse(value)));
export const eventsListInput = z
  .strictObject({
    id: readId.optional(),
    technical: z.boolean().optional(),
    category: z.enum(EVENT_LIST_CATEGORIES).optional(),
    outcome: z.enum(EVENT_LIST_OUTCOMES).optional(),
    actor: readId.optional(),
    runId: readId.optional(),
    via: readId.optional(),
    until: eventDate.optional(),
    topic: readId.optional(),
    entityType: readId.optional(),
    entityId: readId.optional(),
    search: z
      .string()
      .refine((value) => Array.from(value).length <= EVENT_SEARCH_LIMIT)
      .optional(),
    since: eventDate.optional(),
    cursor: z
      .string()
      .refine((value) => EVENT_LIST_CURSOR.test(value) && BigInt(value) <= 9223372036854775807n)
      .optional(),
    afterSnapshot: z.string().regex(EVENT_LIST_SNAPSHOT).optional(),
    limit: z.int().min(1).max(EVENT_LIST_LIMIT).optional(),
  })
  .refine(({ since, until }) => !since || !until || Date.parse(since) <= Date.parse(until), { path: ["until"] });
export type EventsListInput = z.infer<typeof eventsListInput>;
export const eventsListResult = z
  .object({
    items: z
      .object({
        id: readId,
        topic: readId,
        progress: z
          .object({ runId: z.string(), processed: z.number(), total: z.number() })
          .catchall(graphValue.optional())
          .optional(),
      })
      .catchall(graphValue.optional())
      .array(),
    cursor: z.string().optional(),
    snapshot: z.string().optional(),
    total: z.int().nonnegative().optional(),
  })
  .catchall(graphValue.optional());
export type EventsListResult = z.infer<typeof eventsListResult>;
export const eventsListOperation = defineOperation<EventsListInput, EventsListResult>("events.list", (raw) =>
  eventsListResult.parse(raw),
);

export const EVENT_TRACE_ID_LIMIT = 128;
export const eventsTraceInput = z.strictObject({
  eventId: readId.refine((value) => Array.from(value).length <= EVENT_TRACE_ID_LIMIT),
});
const traceSpan = z.object({
  spanId: readId,
  parentSpanId: readId.optional(),
  traceId: readId,
  span: readId,
  startOffsetMs: z.number().nonnegative(),
  durationMs: z.number().nonnegative(),
  status: z.enum(["ok", "error"]),
  errorType: z.string().optional(),
  errorCode: z.string().optional(),
  plugin: z.string().optional(),
});
export type EventTraceSpan = z.infer<typeof traceSpan>;
export const eventsTraceResult = z.object({ spans: traceSpan.array(), complete: z.boolean() });
export type EventsTraceResult = z.infer<typeof eventsTraceResult>;
export const eventsTraceOperation = defineOperation<z.infer<typeof eventsTraceInput>, EventsTraceResult>(
  "events.trace",
  (raw) => eventsTraceResult.parse(raw),
);

export const eventsCatalogInput = z.strictObject({});
const eventCatalogLocale = z.object({ title: z.string(), description: z.string().optional() });
export const eventsCatalogResult = z.object({
  items: z
    .object({
      topic: readId,
      owner: readId,
      locales: z.record(readId, eventCatalogLocale),
      description: z.string().optional(),
      triggerable: z.boolean(),
      eventVersion: z.string().optional(),
      payloadSchema: graphValue.optional(),
    })
    .catchall(graphValue.optional())
    .array(),
});
export const eventsCatalogOperation = defineOperation<Record<string, never>, z.infer<typeof eventsCatalogResult>>(
  "events.catalog",
  (raw) => eventsCatalogResult.parse(raw),
);

export const graphOperation = Object.freeze({
  schema: defineOperation<Record<string, never>, GraphObservation>("graph.schema", (raw) =>
    graphObservation.parse(raw),
  ),
  read: defineOperation<ReadInput, ReadResult>("graph.read", (raw) => graphReadResult.parse(raw)),
  apply: defineOperation<ApplyInput, ApplyResult>("graph.apply", (raw) => graphApplyResult.parse(raw)),
  nodes: defineOperation<NodesInput, z.infer<typeof nodesOutput>>("graph.nodes", (raw) => nodesOutput.parse(raw)),
  counts: defineOperation<CountsInput, z.infer<typeof graphCountsResult>>("graph.counts", (raw) =>
    graphCountsResult.parse(raw),
  ),
  types: defineOperation<TypesInput, z.infer<typeof graphTypesResult>>("graph.types", (raw) =>
    graphTypesResult.parse(raw),
  ),
  search: defineOperation<SearchInput, z.infer<typeof results.search>>("graph.search", (raw) =>
    results.search.parse(raw),
  ),
  show: defineOperation<ShowInput, z.infer<typeof results.show>>("graph.show", (raw) => results.show.parse(raw)),
  batch: defineOperation<BatchInput, BatchResult>("graph.batch_get", (raw) => graphBatchResult.parse(raw)),
  text: defineOperation<TextInput, z.infer<typeof results.text>>("graph.text", (raw) => results.text.parse(raw)),
  neighbors: defineOperation<NeighborsInput, z.infer<typeof results.neighbors>>("graph.neighbors", (raw) =>
    results.neighbors.parse(raw),
  ),
  impact: defineOperation<ImpactInput, z.infer<typeof results.impact>>("graph.impact", (raw) =>
    results.impact.parse(raw),
  ),
  write: defineOperation<GraphWriteEnvelope, GraphWriteReceipt>("graph.write", (raw) => results.write.parse(raw)),
});

/** Bind to the caller's existing scoped operations capability; do not grant new permissions. */
export function graphOperationsClient(operations: Pick<Operations, "invoke">) {
  return Object.freeze({
    schema: (signal?: AbortSignal) => graphOperation.schema.call(operations, {}, signal),
    read: (input: ReadInput = {}, signal?: AbortSignal) => graphOperation.read.call(operations, input, signal),
    apply: (input: ApplyInput, signal?: AbortSignal) => graphOperation.apply.call(operations, input, signal),
    nodes: (input: NodesInput, signal?: AbortSignal) => graphOperation.nodes.call(operations, input, signal),
    counts: (input: CountsInput, signal?: AbortSignal) => graphOperation.counts.call(operations, input, signal),
    types: (input: TypesInput = {}, signal?: AbortSignal) => graphOperation.types.call(operations, input, signal),
    search: (input: SearchInput = {}, signal?: AbortSignal) => graphOperation.search.call(operations, input, signal),
    show: (input: ShowInput, signal?: AbortSignal) => graphOperation.show.call(operations, input, signal),
    batch: (input: BatchInput, signal?: AbortSignal) => graphOperation.batch.call(operations, input, signal),
    text: (input: TextInput, signal?: AbortSignal) => graphOperation.text.call(operations, input, signal),
    neighbors: (input: NeighborsInput, signal?: AbortSignal) =>
      graphOperation.neighbors.call(operations, input, signal),
    impact: (input: ImpactInput, signal?: AbortSignal) => graphOperation.impact.call(operations, input, signal),
    write: (input: WriteInput | GroundedWriteInput, signal?: AbortSignal) =>
      graphOperation.write.call(operations, input, signal),
  });
}
