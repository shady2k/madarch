import { universalReceiptPrefix } from "./receipt-keys.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import type {
  ApplyOutcome,
  Graph,
  GraphStorage,
  GraphTransaction,
  Justification,
  Scope,
  WriteGap,
} from "@madarch/contract-graph";
import { validateEvidence, validateReferences, type NodeWritePolicy } from "./evidence.ts";
import { obj, type Row } from "./grounding.ts";

type EventGroupMeta = {
  readonly id: string;
  readonly primaryRequestId: string;
};
type Unit = {
  scope: Scope;
  tx: GraphTransaction;
  evidence: Map<string, Scope>;
  groundable: Map<string, Scope>;
  active: boolean;
  eventGroup?: EventGroupMeta | undefined;
};
type CurrentUnit = (scope: Scope) => Unit | undefined;

class DryRun extends Error {}
class UnconfirmedStatement extends Error {
  constructor(readonly gaps: readonly WriteGap[]) {
    super("Statement has no verified source");
  }
}

function currentUnit(current: AsyncLocalStorage<Unit>, scope: Scope) {
  const unit = current.getStore();
  if (!unit) return undefined;
  const owner = unit.scope;
  if (
    !unit.active ||
    owner.graphId !== scope.graphId ||
    owner.subject !== scope.subject ||
    owner.revision !== scope.revision
  )
    throw new Error("Invalid atomic graph scope");
  return unit;
}

async function checkStatements(unit: Unit, policy?: NodeWritePolicy) {
  for (const [id, writer] of unit.evidence) {
    const rows = await unit.tx.getByIds([id]);
    const gaps = await validateEvidence(unit.tx, writer, rows, false, policy);
    if (gaps.length) throw new UnconfirmedStatement(gaps);
  }
  for (const [id, writer] of unit.groundable) {
    const rows = await unit.tx.getByIds([id]);
    const gaps = await validateReferences(unit.tx, rows, policy, writer, false);
    if (gaps.length) throw new UnconfirmedStatement(gaps);
  }
}

type AtomicOptions = NonNullable<Parameters<NonNullable<Graph["atomic"]>>[3]>;
function batchReceipt(scope: Scope, options: AtomicOptions | undefined) {
  if (!options || options.dryRun) return;
  const key = `${universalReceiptPrefix}${JSON.stringify([scope.subject, scope.audit?.actor.id ?? scope.subject, options.key])}`;
  return { key, intent: options.intent };
}
function eventGroupMeta(
  scope: Scope,
  receipt: ReturnType<typeof batchReceipt>,
  options: AtomicOptions | undefined,
): EventGroupMeta | undefined {
  if (!receipt || !options?.primaryRequestId) return undefined;
  const digest = createHash("sha256")
    .update(JSON.stringify(["event-group", scope.graphId, receipt.key]))
    .digest("hex");
  return { id: `grp:${digest.slice(0, 24)}`, primaryRequestId: options.primaryRequestId };
}
function tagGroupEvents(
  group: EventGroupMeta | undefined,
  requestId: string,
  events: Parameters<GraphTransaction["record"]>[2],
) {
  if (!group || !events?.length) return events;
  const hasEntityEvent = requestId === group.primaryRequestId && events.some((e) => e.topic.startsWith("entity."));
  return events.map((entry, index) => {
    const isPrimary =
      requestId === group.primaryRequestId && (hasEntityEvent ? entry.topic.startsWith("entity.") : index === 0);
    return { ...entry, groupId: group.id, ...(isPrimary && { primary: true }) };
  });
}
function rejected(options: ErrorOptions, evidence?: DryRun | UnconfirmedStatement) {
  const error = Object.assign(new Error("Atomic graph operation rejected", options), { outcome: "rolled_back" });
  return { error, result: atomicRejection(evidence) };
}
function atomicRejection(evidence: DryRun | UnconfirmedStatement | undefined) {
  if (evidence instanceof UnconfirmedStatement)
    return { outcome: "rolled_back", reason: "unconfirmed_statement", gaps: evidence.gaps } as const;
  if (evidence) return { outcome: "rolled_back", preview: true } as const;
  return { outcome: "rolled_back" } as const;
}
async function processUnit(
  unit: Unit,
  current: AsyncLocalStorage<Unit>,
  work: Parameters<NonNullable<Graph["atomic"]>>[2],
  signal: AbortSignal,
  policy?: NodeWritePolicy,
) {
  try {
    const results = await current.run(unit, work);
    await checkStatements(unit, policy);
    signal.throwIfAborted();
    return typeof results === "undefined" ? undefined : results;
  } finally {
    unit.active = false;
  }
}
const validScope = (scope: Scope) => [scope.graphId, scope.subject, scope.revision].every(Boolean);
async function existingReceipt(tx: GraphTransaction, receipt: ReturnType<typeof batchReceipt>) {
  if (!receipt) return;
  const previous = await tx.receipt(receipt.key);
  if (previous === undefined) return;
  if (previous === receipt.intent) return { matches: true };
  if (!previous.startsWith("{")) return { matches: false };
  const saved = JSON.parse(previous) as Pick<ApplyOutcome, "results"> & { intent: string };
  return { matches: saved.intent === receipt.intent, results: saved.results };
}
function settleAtomic(
  outcome: ApplyOutcome,
  execution: {
    existing?: NonNullable<Awaited<ReturnType<typeof existingReceipt>>>;
    results?: ApplyOutcome["results"];
  },
): ApplyOutcome {
  if (outcome.outcome !== "committed") return outcome;
  const { existing } = execution;
  if (existing && !existing.matches) return { outcome: "rolled_back", idempotencyConflict: true };
  const results = existing ? existing.results : execution.results;
  return { ...outcome, ...(existing && { replayed: true }), ...(results && { results }) };
}
function createAtomic(
  storage: GraphStorage,
  current: AsyncLocalStorage<Unit>,
  policy?: NodeWritePolicy,
): NonNullable<Graph["atomic"]> {
  return async (scope, signal, work, options) => {
    if (!validScope(scope) || current.getStore()) throw new Error("Invalid atomic graph operation");
    const receipt = batchReceipt(scope, options);
    const execution: {
      existing?: NonNullable<Awaited<ReturnType<typeof existingReceipt>>>;
      results?: ApplyOutcome["results"];
      rejection?: ReturnType<typeof rejected>;
    } = {};
    try {
      const outcome = await storage.transaction(scope, signal, async (tx) => {
        const existing = await existingReceipt(tx, receipt);
        if (existing) {
          execution.existing = existing;
          return;
        }
        try {
          const unit: Unit = {
            scope,
            tx,
            evidence: new Map(),
            groundable: new Map(),
            active: true,
            eventGroup: eventGroupMeta(scope, receipt, options),
          };
          execution.results = await processUnit(unit, current, work, signal, policy);
          if (options?.dryRun) throw new DryRun();
          if (receipt)
            await tx.record(receipt.key, JSON.stringify({ intent: receipt.intent, results: execution.results }));
        } catch (cause) {
          const evidence = cause instanceof DryRun || cause instanceof UnconfirmedStatement ? cause : undefined;
          execution.rejection = rejected({ cause }, evidence);
          throw execution.rejection.error;
        }
      });
      return settleAtomic(outcome, execution);
    } catch (error) {
      const rejection = execution.rejection;
      if (rejection && error === rejection.error) return rejection.result;
      throw error;
    }
  };
}

const isGroundable = (value: Row, policy?: NodeWritePolicy) => Boolean(policy?.(value)?.groundingBlocks?.length);

function trackWrittenRow(unit: Unit, scope: Scope, row: Justification, policy?: NodeWritePolicy) {
  const fact = obj(row.fact);
  if (fact["kind"] !== "node") return;
  const raw = fact["value"];
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return;
  const value = obj(raw);
  if (value["entityType"] === "statement" || obj(value["evidence"])["kind"] === "structural")
    unit.evidence.set(row.id, scope);
  else if (isGroundable(value, policy)) unit.groundable.set(row.id, scope);
}

function transaction(
  storage: GraphStorage,
  getUnit: CurrentUnit,
  policy?: NodeWritePolicy,
): GraphStorage["transaction"] {
  return async (scope, signal, work) => {
    const unit = getUnit(scope);
    if (!unit) return storage.transaction(scope, signal, work);
    signal.throwIfAborted();
    await work({
      ...unit.tx,
      async upsert(rows) {
        await unit.tx.upsert(rows);
        for (const row of rows) trackWrittenRow(unit, scope, row, policy);
      },
      async record(requestId, payload, events, dispatch = events) {
        await unit.tx.record(requestId, payload, tagGroupEvents(unit.eventGroup, requestId, events), dispatch);
      },
    });
    return { outcome: "committed" };
  };
}

function read(storage: GraphStorage, getUnit: CurrentUnit): GraphStorage["read"] {
  return (scope, signal) => {
    const unit = getUnit(scope);
    if (!unit) return storage.read(scope, signal);
    if (!unit.tx.read) throw new Error("Graph storage does not provide transactional reads");
    signal.throwIfAborted();
    return unit.tx.read();
  };
}

function bindIndexedReads(storage: GraphStorage, wrapped: GraphStorage, getUnit: CurrentUnit) {
  // Indexed reads use the transaction snapshot while a unit is open.
  const nodes = storage.readNodes?.bind(storage);
  if (nodes) {
    if (storage.supportsNodeIds) (wrapped as { supportsNodeIds?: true }).supportsNodeIds = true;
    wrapped.readNodes = (scope, type, signal, fields, page) => {
      const unit = getUnit(scope);
      if (!unit) return nodes(scope, type, signal, fields, page);
      signal.throwIfAborted();
      if (page?.nodeIds !== undefined) return wrapped.read(scope, signal);
      return (type === undefined ? undefined : unit.tx.readNodes?.(type, fields)) ?? wrapped.read(scope, signal);
    };
  }
  const edges = storage.readEdges?.bind(storage);
  if (edges) {
    wrapped.readEdges = (scope, ids, signal, page) => {
      const unit = getUnit(scope);
      if (!unit) return edges(scope, ids, signal, page);
      signal.throwIfAborted();
      if (typeof ids === "string") return unit.tx.readEdges?.(ids) ?? wrapped.read(scope, signal);
      return ids.length === 1 && ids[0] !== undefined
        ? (unit.tx.readEdges?.(ids[0]) ?? wrapped.read(scope, signal))
        : wrapped.read(scope, signal);
    };
  }
}

export function atomicGraphStorage(storage: GraphStorage, policy?: NodeWritePolicy) {
  const current = new AsyncLocalStorage<Unit>();
  const getUnit = (scope: Scope) => currentUnit(current, scope);
  const readRows = read(storage, getUnit);
  const wrapped: GraphStorage = {
    ...storage,
    transaction: transaction(storage, getUnit, policy),
    read: readRows,
    getByIds(scope, ids, signal) {
      const unit = getUnit(scope);
      if (unit) return unit.tx.getByIds(ids);
      return (
        storage.getByIds?.(scope, ids, signal) ??
        storage.read(scope, signal).then((rows) => rows.filter((r) => ids.includes(r.id)))
      );
    },
  };
  bindIndexedReads(storage, wrapped, getUnit);
  return {
    atomic: createAtomic(storage, current, policy),
    storage: wrapped,
    inAtomic: () => current.getStore()?.active === true,
  };
}
