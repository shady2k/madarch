import type { EventOperationCode, EventPresentation, EventResultCode } from "@madarch/contract-event-log";
export { proposedStatementName, publicGraphTitle } from "./statement-name.ts";
import type { GraphObservation } from "./graph-observation.ts";
import type { EventLogEntry, EventPurpose } from "@madarch/contract-event-log";
import type { Audit } from "@madarch/contract-audit";
import type { ServiceToken } from "@madarch/plugin-api";
export { eventRelation, isRelation } from "./event-relation.ts";
export { graphObservation, type GraphObservation } from "./graph-observation.ts";
export { GRAPH_EVENTS } from "./events.ts";
export { nodeListFilter, nodeListRelations } from "./node-list-input.ts";
export {
  NODE_SORT_CASE_FOLD_FROM,
  NODE_SORT_CASE_FOLD_TO,
  NODE_SORT_DIGIT_KIND,
  NODE_SORT_TEXT_KIND,
  NODE_SORT_TOKEN_PATTERN,
  compareCodePoints,
  compareNodeSortTieBreaker,
  compareNodeSortValue,
  foldNodeSortCase,
  toNodeSortString,
} from "./node-sort.ts";
export { decodeGraphReadRow, graphRow, graphValue, type GraphRow, type GraphValue } from "./graph-values.ts";
import type { GraphBatchItem, GraphRow, GraphValue } from "./graph-values.ts";
export { graphBatchItems, type GraphBatchItem } from "./graph-values.ts";

/** graphId is the isolation boundary. */
export interface Scope {
  readonly graphId: string;
  readonly eventPurpose?: EventPurpose;
  readonly audit?: Audit;
  readonly subject: string;
  readonly revision: string;
  /**
   * Positive server-only grant allowing a trusted deterministic importer to bypass automation
   * evidence checks for non-statement deterministic nodes with valid source locators.
   * Never derive from request payloads or raw fillMode.
   */
  readonly trustedDeterministicImport?: boolean;
}
export interface Justification {
  readonly id: string;
  readonly fact: unknown;
  readonly validFrom: string;
  readonly revokedAt?: string;
}
export type SupportChange =
  | { readonly action: "support"; readonly id: string; readonly fact: unknown; readonly validFrom: string }
  | { readonly action: "revoke"; readonly id: string; readonly revokedAt: string };
export interface Change {
  readonly kind: string;
  readonly value: unknown;
}
/** A cursor is bound to the issuing graphId, subject and rights revision; reject forged or foreign cursors. */
export interface Query {
  readonly cursor?: string;
  readonly limit?: number;
  /** ISO timestamp selecting the historical support state. */
  readonly asOf?: string;
  /** Return visible justification envelopes, including those for node and edge facts. */
  readonly includeJustifications?: boolean;
  /** Return only items matching these justification IDs when provided. */
  readonly ids?: readonly string[];
  /** Return only items whose justification ID starts with this prefix when provided. */
  readonly idPrefix?: string;
  /** Restrict results to node facts with an exact entity type. */
  readonly nodeType?: string;
  readonly nodeIds?: readonly string[];
  /** Restrict results to edge facts whose fromId or toId equals this node ID. */
  readonly edgeEndpointId?: string;
  readonly edgeEndpointIds?: readonly string[];
  /** Restrict results to node facts whose trimmed string fields match all predicates. */
  readonly nodeFields?: readonly { readonly field: string; readonly value: string; readonly ignoreCase?: boolean }[];
}
export interface NodeListRelation {
  readonly originId: string;
  readonly key: string;
  readonly direction: "in" | "out";
}
export interface NodeListSort {
  readonly field: string;
  readonly direction: "asc" | "desc";
}
export type NodeListFilter =
  | {
      readonly op: "eq" | "neq" | "in" | "contains" | "is-empty" | "not-empty";
      readonly field: string;
      readonly value?: GraphValue | undefined;
    }
  | {
      readonly op: "and" | "or";
      readonly items: readonly NodeListFilter[];
    };
export interface NodeListQuery {
  readonly nodeType: string;
  readonly asOf?: string;
  readonly where?: GraphRow;
  readonly nodeFields?: readonly { readonly field: string; readonly value: string; readonly ignoreCase?: boolean }[];
  readonly arrayContains?: readonly { readonly field: string; readonly value: string }[];
  readonly filter?: NodeListFilter;
  readonly search?: string;
  readonly sort?: NodeListSort;
  readonly relations?: readonly NodeListRelation[];
  readonly offset: number;
  readonly limit: number;
}
export interface NodeListPage {
  readonly items: readonly unknown[];
  readonly total: number;
}
export interface GraphSearch {
  readonly query?: string;
  readonly path?: string;
  readonly type?: string;
  readonly fields?: Readonly<Record<string, string | number | boolean | null>>;
  readonly after?: string;
  readonly limit: number;
  readonly allowed?: readonly string[];
}
export interface GraphSearchPage {
  readonly items: readonly Justification[];
  readonly total: number;
}
export const GRAPH_DEFAULT_LIMIT = 100;
export const GRAPH_MAX_LIMIT = 500;
export interface Page {
  readonly items: readonly unknown[];
  readonly cursor?: string;
}
interface GraphEventQuery {
  readonly id?: string | undefined;
  readonly topic?: string | undefined;
  readonly entityType?: string | undefined;
  readonly entityId?: string | undefined;
  readonly search?: string | undefined;
  readonly category?: "changes" | "runs" | "errors" | "technical" | "all" | undefined;
  readonly outcome?: EventResultCode | undefined;
  readonly operation?: EventOperationCode | undefined;
  readonly runId?: string | undefined;
  readonly actor?: string | undefined;
  readonly via?: string | undefined;
  readonly until?: string | undefined;
  readonly since?: string | undefined;
  readonly cursor?: string | undefined;
  readonly afterSnapshot?: string | undefined;
  readonly limit?: number | undefined;
}
interface GraphEventEntry extends EventLogEntry {
  /** Internal dispatch hints; not included in the event payload. */
  readonly translationChanged?: boolean;
  readonly translationFields?: readonly string[];
}

export interface GraphEntityEventPayload {
  /** Top-level names only. Journal entries must not expose raw field values. */
  readonly changedFields?: readonly string[];
}
interface GraphEventRecord extends GraphEventEntry {
  readonly seq: number;
  readonly presentation?: EventPresentation;
  readonly groupEvents?: readonly GraphEventRecord[];
}
interface GraphEventPage {
  readonly items: readonly GraphEventRecord[];
  readonly cursor?: string;
  readonly snapshot?: string;
  readonly total?: number;
}
/** Machine-readable result of Graph.apply: rolled_back before COMMIT, committed after confirmation,
 * or unknown when confirmation is lost (must not be treated as rollback or blindly retried). */
export interface WriteGap {
  readonly code:
    | "unverified_evidence"
    | "stale_fragment_digest"
    | "invalid_target_ref"
    | "missing_relation"
    | "revoked_node"
    | "edge_blocked";
  readonly entityId: string;
  readonly field?: string;
  readonly fix: string;
}
export interface GraphWriteResult {
  readonly ref?: string;
  readonly action: string;
  readonly id: string;
  readonly version: number;
  readonly status: "created" | "updated" | "unchanged" | "deleted" | "confirmed" | "linked" | "unlinked";
}
export interface ApplyOutcome {
  readonly results?: readonly GraphWriteResult[];
  readonly gaps?: readonly WriteGap[];
  readonly preview?: true;
  readonly replayed?: true;
  readonly idempotencyConflict?: true;
  readonly outcome: "rolled_back" | "committed" | "unknown";
  readonly reason?: "unconfirmed_statement" | "revoked_node" | "edge_blocked";
  readonly conflict?: "version" | "relations" | "placement" | "source" | "overlay";
  readonly value?: { readonly entity: unknown; readonly unchanged?: true };
}
type Placement = { readonly at: "first" | "last" } | { readonly at: "before" | "after"; readonly edgeId: string };
type Endpoint = { readonly id: string; readonly entityType: string };
export type OrderedEdge = {
  readonly id: string;
  readonly fromId: string;
  readonly toId: string;
  readonly relationType: string;
  readonly placement?: Placement;
  readonly expectedVersion?: number;
  readonly action: "link" | "move" | "unlink";
  readonly metadata?: GraphRow;
  readonly singleOwner?: boolean;
  readonly canRead: (node: Endpoint) => boolean;
  readonly accepts: (from: Endpoint, to: Endpoint) => boolean;
};
/** A serializable transaction for a single graph with addressable batch I/O. */
export interface GraphTransaction {
  /** Check live incident edges under the same graph lock as upsert. */
  liveEdges?(id: string, at: string): Promise<readonly Justification[]>;
  /** Compatibility check for stores that cannot enumerate edges; insufficient for revoking a key edge. */
  hasLiveEdges?(id: string, at: string): Promise<boolean>;
  orderedEdges?(id: string, relationType: string, incoming: boolean): Promise<readonly Justification[]>;
  read?(): Promise<readonly Justification[]>;
  readNodes?(nodeType: string, fields?: Query["nodeFields"]): Promise<readonly Justification[]>;
  readEdges?(endpointId: string): Promise<readonly Justification[]>;
  getByIds(ids: readonly string[]): Promise<readonly Justification[]>;
  upsert(items: readonly Justification[]): Promise<void>;
  updateReceipt?(requestId: string, payload: string): Promise<void>;
  receipt(requestId: string): Promise<string | undefined>;
  record(
    requestId: string,
    payload: string,
    events?: readonly GraphEventEntry[],
    dispatch?: readonly GraphEventEntry[],
  ): Promise<void>;
}
/** Implementations serialize per graph and commit changed justifications and one receipt atomically.
 * Cancellation before commit rolls back; loss of commit confirmation returns unknown.
 * Reads enforce scope and see only committed data. */
export interface GraphStorage {
  transaction(scope: Scope, signal: AbortSignal, work: (tx: GraphTransaction) => Promise<void>): Promise<ApplyOutcome>;
  read(scope: Scope, signal: AbortSignal): Promise<readonly Justification[]>;
  /** Aggregate distinct visible node IDs by requested type. Undefined requests the portable fallback. */
  countNodesWithRevision?(
    scope: Scope,
    types: readonly string[],
    at: number,
    signal: AbortSignal,
  ): Promise<{ readonly revision: string; readonly counts: ReadonlyMap<string, number> } | undefined>;
  countNodes?(
    scope: Scope,
    types: readonly string[],
    at: number,
    signal: AbortSignal,
  ): Promise<ReadonlyMap<string, number> | undefined>;
  readonly supportsNodeIds?: true;
  readNodes?(
    scope: Scope,
    nodeType: string | undefined,
    signal: AbortSignal,
    nodeFields?: Query["nodeFields"],
    page?: { readonly limit: number; readonly afterId?: string; readonly nodeIds?: readonly string[] },
  ): Promise<readonly Justification[]>;
  readNodePage?(scope: Scope, query: NodeListQuery, at: number, signal: AbortSignal): Promise<NodeListPage>;
  readEdges?(
    scope: Scope,
    endpointIds: string | readonly string[],
    signal: AbortSignal,
    page?: { readonly limit: number; readonly afterId?: string },
  ): Promise<readonly Justification[]>;
  getByIds?(scope: Scope, ids: readonly string[], signal: AbortSignal): Promise<readonly Justification[]>;
  getByIdPrefix?(
    scope: Scope,
    prefix: string,
    signal: AbortSignal,
    page?: { readonly limit: number; readonly afterId?: string; readonly at?: number },
  ): Promise<readonly Justification[]>;
  observe?(
    scope: Scope,
    allowed: readonly string[] | undefined,
    signal: AbortSignal,
  ): Promise<GraphObservation | undefined>;
  search?(scope: Scope, query: GraphSearch, signal: AbortSignal): Promise<GraphSearchPage | undefined>;
  listEvents?(scope: Scope, query: GraphEventQuery, signal: AbortSignal): Promise<GraphEventPage>;
}
/** Owner prepares a batch from current facts under the graph's write lock. */
interface GraphBatch {
  readonly ids: readonly string[];
  readonly intent: unknown;
  readonly progress: {
    readonly runId: string;
    readonly producerId: string;
    readonly processed: number;
    readonly total: number;
  };
  prepare(rows: readonly Justification[]): { changes: readonly Change[]; items: readonly GraphBatchItem[] };
}
interface OverlayCondition {
  readonly id: string;
  readonly entityType: string;
  readonly overlay: { readonly l: string; readonly s: number; readonly r: number; readonly f: Record<string, unknown> };
}
export interface BatchTranslationTarget {
  readonly id: string;
  readonly entityType: string;
  readonly version: number;
}

interface ExpectedApproval {
  readonly entityId?: string;
  readonly fragmentField?: string;
  readonly fragmentId?: string;
  readonly fragmentDigest?: string;
  readonly sourceId: string;
  readonly sourceLocator: string;
  readonly sourceDigest: string;
  readonly statementVersion: number;
}
export interface Graph {
  /** Derive an anchor for an explicitly declared new binding from its proposed entity fields. */
  fragmentDigests?(
    scope: Scope,
    entity: { id: string; type?: string },
    fields: readonly string[],
    signal: AbortSignal,
  ): Promise<readonly { field: string; id: string; digest: string }[]>;
  digestFragments?(
    value: GraphRow,
    fields: readonly string[],
  ): Promise<readonly { field: string; id: string; digest: string }[]>;
  digestNewBinding?(value: GraphRow, field: string, id: string): Promise<string | undefined>;
  /** Execute graph operations as one unit. A rejected callback rolls back all enclosed writes. */
  atomic?(
    scope: Scope,
    signal: AbortSignal,
    work: () => Promise<void> | Promise<readonly GraphWriteResult[]>,
    options?: Readonly<{ key: string; intent: string; dryRun: boolean; primaryRequestId?: string }>,
  ): Promise<ApplyOutcome>;
  /** Before COMMIT is passed to the driver, cancellation rolls back and returns { outcome: "rolled_back" }.
   * Confirmed commit returns { outcome: "committed" }. If confirmation is lost after COMMIT is sent,
   * return { outcome: "unknown" } (not cancelled). */
  apply(
    scope: Scope,
    requestId: string,
    changes: readonly Change[],
    signal: AbortSignal,
    condition?:
      | { readonly ordered: OrderedEdge }
      | OverlayCondition
      | ({ readonly id: string; readonly expectedVersion: number } & (
          | {
              readonly observedVersion: number | undefined;
              readonly patch: unknown;
              readonly expectedApproval?: ExpectedApproval;
            }
          | {
              readonly entityType: string;
              readonly ownedEdge?: { readonly relationType: string; readonly side: "from" | "to" };
            }
        )),
    batch?: GraphBatch,
  ): Promise<ApplyOutcome>;
  /** Immutable targets of a committed batch in this graph. The offset is stable across retries. */
  batchTranslationOffset?(scope: Scope, requestId: string, signal: AbortSignal): Promise<number>;
  checkpointBatchTranslation?(scope: Scope, requestId: string, offset: number, signal: AbortSignal): Promise<void>;
  listBatchTranslationTargets?(
    scope: Scope,
    requestId: string,
    offset: number,
    limit: number,
    signal: AbortSignal,
  ): Promise<{ readonly items: readonly BatchTranslationTarget[]; readonly nextOffset?: number }>;
  /** An aborted read must not return an unfinished result. */
  read(scope: Scope, query: Query, signal: AbortSignal): Promise<Page>;
  queryNodes?(scope: Scope, query: NodeListQuery, signal: AbortSignal): Promise<NodeListPage>;
  countNodesWithRevision?(
    scope: Scope,
    types: readonly string[],
    at: number,
    signal: AbortSignal,
  ): Promise<{ readonly revision: string; readonly counts: ReadonlyMap<string, number> } | undefined>;
  countNodes?(
    scope: Scope,
    types: readonly string[],
    at: number,
    signal: AbortSignal,
  ): Promise<ReadonlyMap<string, number> | undefined>;
  observe?(
    scope: Scope,
    allowed: readonly string[] | undefined,
    signal: AbortSignal,
  ): Promise<GraphObservation | undefined>;
  search?(scope: Scope, query: GraphSearch, signal: AbortSignal): Promise<GraphSearchPage | undefined>;
  listEvents?(scope: Scope, query: GraphEventQuery, signal: AbortSignal): Promise<GraphEventPage>;
}
export const graphStorage: ServiceToken<GraphStorage> = {
  name: "graph.storage",
  version: "1.0.0",
  contract: {
    requiredMethods: ["transaction", "read"],
    controls: {
      transaction: { 1: "signal", 2: "callback" },
      read: { 1: "signal" },
      countNodes: { 3: "signal" },
      countNodesWithRevision: { 3: "signal" },
      readNodes: { 2: "signal" },
      readNodePage: { 3: "signal" },
      readEdges: { 2: "signal" },
      getByIds: { 2: "signal" },
      getByIdPrefix: { 2: "signal" },
      observe: { 2: "signal" },
      search: { 2: "signal" },
      listEvents: { 2: "signal" },
    },
  },
};
export const graph: ServiceToken<Graph> = {
  name: "graph",
  version: "1.0.0",
  contract: {
    requiredMethods: ["apply", "read"],
    controls: {
      atomic: { 1: "signal", 2: "callback" },
      fragmentDigests: { 3: "signal" },
      apply: { 3: "signal", 5: ["prepare"] },
      read: { 2: "signal" },
      queryNodes: { 2: "signal" },
      countNodes: { 3: "signal" },
      countNodesWithRevision: { 3: "signal" },
      observe: { 2: "signal" },
      search: { 2: "signal" },
      listEvents: { 2: "signal" },
    },
  },
};
