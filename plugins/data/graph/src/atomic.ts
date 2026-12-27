import { AsyncLocalStorage } from "node:async_hooks";
import type { Graph, GraphStorage, GraphTransaction, Scope } from "@madarch/contract-graph";
import { validateEvidence } from "./evidence.ts";

type Unit = {
  scope: Scope;
  tx: GraphTransaction;
  statements: Map<string, Scope>;
  active: boolean;
};
type CurrentUnit = (scope: Scope) => Unit | undefined;
const rejected = Object.assign(new Error("Atomic graph operation rejected"), { outcome: "rolled_back" });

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

async function checkStatements(unit: Unit) {
  for (const [id, writer] of unit.statements) {
    const rows = await unit.tx.getByIds([id]);
    if (!(await validateEvidence(unit.tx, writer, rows, false))) throw rejected;
  }
}

function createAtomic(storage: GraphStorage, current: AsyncLocalStorage<Unit>): NonNullable<Graph["atomic"]> {
  return async (scope, signal, work) => {
    if (!scope.graphId || !scope.subject || !scope.revision || current.getStore())
      throw new Error("Invalid atomic graph operation");
    try {
      return await storage.transaction(scope, signal, async (tx) => {
        const unit: Unit = { scope, tx, statements: new Map(), active: true };
        try {
          await current.run(unit, work);
          await checkStatements(unit);
          signal.throwIfAborted();
        } catch {
          throw rejected;
        } finally {
          unit.active = false;
        }
      });
    } catch (error) {
      if (error === rejected) return { outcome: "rolled_back" };
      throw error;
    }
  };
}

function transaction(storage: GraphStorage, getUnit: CurrentUnit): GraphStorage["transaction"] {
  return async (scope, signal, work) => {
    const unit = getUnit(scope);
    if (!unit) return storage.transaction(scope, signal, work);
    signal.throwIfAborted();
    await work({
      ...unit.tx,
      async upsert(rows) {
        await unit.tx.upsert(rows);
        for (const row of rows) {
          const fact = row.fact as { kind?: unknown; value?: { entityType?: unknown } } | null;
          if (fact?.kind === "node" && fact.value?.entityType === "statement") unit.statements.set(row.id, scope);
        }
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

export function atomicGraphStorage(storage: GraphStorage) {
  const current = new AsyncLocalStorage<Unit>();
  const getUnit = (scope: Scope) => currentUnit(current, scope);
  const readRows = read(storage, getUnit);
  const wrapped: GraphStorage = {
    ...storage,
    transaction: transaction(storage, getUnit),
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
  // Indexed reads use the transaction snapshot while a unit is open.
  const nodes = storage.readNodes?.bind(storage);
  if (nodes) {
    wrapped.readNodes = (scope, type, signal, fields) =>
      getUnit(scope) ? readRows(scope, signal) : nodes(scope, type, signal, fields);
  }
  const edges = storage.readEdges?.bind(storage);
  if (edges)
    wrapped.readEdges = (scope, id, signal) => (getUnit(scope) ? readRows(scope, signal) : edges(scope, id, signal));
  return {
    atomic: createAtomic(storage, current),
    storage: wrapped,
    inAtomic: () => current.getStore()?.active === true,
  };
}
