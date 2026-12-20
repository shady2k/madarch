import type { Operations } from "@madarch/contract-operations";

type Row = Readonly<Record<string, unknown>>;
const rec = (v: unknown): Row => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {});

const upsertPairs = (ops: Operations) => {
  const allowed = new Set(ops.list());
  return [...allowed].flatMap((n) => {
    const p = n.endsWith(".upsert") ? n.slice(0, -7) : "";
    const k = p && allowed.has(`${p}.schema`) ? ops.describe(n)?.entityKind : undefined;
    return k ? [[p, k] as const] : [];
  });
};

export async function discoverInventory(ops: Operations, signal: AbortSignal) {
  const observed = rec(await ops.invoke("graph.schema", {}, signal));
  const counts = new Map((Array.isArray(observed.types) ? observed.types : []).map((v) => [rec(v).type, rec(v).count]));
  const kinds: { kind: string; schema: Row; observedCount: unknown }[] = [];
  for (const [prefix, kind] of upsertPairs(ops)) {
    signal.throwIfAborted();
    const schema = rec(await ops.invoke(`${prefix}.schema`, {}, signal));
    if (schema.kind === kind) kinds.push({ kind, schema, observedCount: counts.get(prefix) ?? 0 });
  }
  return { kinds, observed };
}
