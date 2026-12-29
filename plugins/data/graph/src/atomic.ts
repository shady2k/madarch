import { AsyncLocalStorage } from "node:async_hooks";
import type { Graph, GraphStorage, GraphTransaction, Scope, WriteGap } from "@madarch/contract-graph";
import { validateEvidence, validateReferences, type NodeWritePolicy } from "./evidence.ts";

type Unit = {
  scope: Scope;
  tx: GraphTransaction;
  statements: Map<string, Scope>;
  groundable: Map<string, Scope>;
  active: boolean;
};
type CurrentUnit = (scope: Scope) => Unit | undefined;
class UnconfirmedStatement extends Error {
  constructor(readonly gaps: readonly WriteGap[]) {
    super("Statement has no verified source");
  }
}
const rejected = (cause: unknown) =>
  Object.assign(new Error("Atomic graph operation rejected", { cause }), {
    outcome: "rolled_back",
  });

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
  for (const [id, writer] of unit.statements) {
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

function createAtomic(
  storage: GraphStorage,
  current: AsyncLocalStorage<Unit>,
  policy?: NodeWritePolicy,
): NonNullable<Graph["atomic"]> {
  return async (scope, signal, work) => {
    if (![scope.graphId, scope.subject, scope.revision].every(Boolean) || current.getStore())
      throw new Error("Invalid atomic graph operation");
    let rejection: Error | undefined;
    try {
      return await storage.transaction(scope, signal, async (tx) => {
        const unit: Unit = { scope, tx, statements: new Map(), groundable: new Map(), active: true };
        try {
          await current.run(unit, work);
          await checkStatements(unit, policy);
          signal.throwIfAborted();
        } catch (cause) {
          rejection = rejected(cause);
          throw rejection;
        } finally {
          unit.active = false;
        }
      });
    } catch (error) {
      if (rejection && error === rejection) {
        const evidence = rejection.cause;
        return evidence instanceof UnconfirmedStatement
          ? { outcome: "rolled_back", reason: "unconfirmed_statement", gaps: evidence.gaps }
          : { outcome: "rolled_back" };
      }
      throw error;
    }
  };
}

const isGroundable = (value: Record<string, unknown>, policy?: NodeWritePolicy) =>
  Boolean(policy?.(value)?.groundingBlocks?.length);

function trackWrittenRow(unit: Unit, scope: Scope, row: { id: string; fact: unknown }, policy?: NodeWritePolicy) {
  const fact = row.fact as { kind?: unknown; value?: Record<string, unknown> } | null;
  if (fact?.kind !== "node" || !fact.value) return;
  if (fact.value.entityType === "statement") unit.statements.set(row.id, scope);
  else if (isGroundable(fact.value, policy)) unit.groundable.set(row.id, scope);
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
    wrapped.readNodes = (scope, type, signal, fields) => {
      const unit = getUnit(scope);
      if (!unit) return nodes(scope, type, signal, fields);
      signal.throwIfAborted();
      return (type === undefined ? undefined : unit.tx.readNodes?.(type, fields)) ?? wrapped.read(scope, signal);
    };
  }
  const edges = storage.readEdges?.bind(storage);
  if (edges) {
    wrapped.readEdges = (scope, id, signal) => {
      const unit = getUnit(scope);
      if (!unit) return edges(scope, id, signal);
      signal.throwIfAborted();
      return unit.tx.readEdges?.(id) ?? wrapped.read(scope, signal);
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
