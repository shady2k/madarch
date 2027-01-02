import type { Operations } from "@madarch/contract-operations";

type Row = Readonly<Record<string, unknown>>;
type KeyEdge = { relationType: string; side?: "from" | "to" };
type Access = { ops: Operations; signal: AbortSignal };
const row = (value: unknown): Row | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Row) : undefined;
const itemsOf = (page: Row | undefined): readonly unknown[] =>
  Array.isArray(page?.items) ? (page.items as unknown[]) : [];

async function* pages({ ops, signal }: Access, operation: string, input: Row) {
  let cursor: string | undefined;
  do {
    const page = row(await ops.invoke(operation, { ...input, ...(cursor && { cursor }) }, signal));
    yield page;
    cursor = typeof page?.cursor === "string" ? page.cursor : undefined;
  } while (cursor);
}

async function matchesOwner(access: Access, id: string, edge: KeyEdge, ownerId: string | undefined) {
  const input = { id, direction: edge.side === "to" ? "in" : "out", relationTypes: [edge.relationType] };
  for await (const page of pages(access, "graph.neighbors", input)) {
    const items = itemsOf(page);
    if (!ownerId) return page?.status === "found" && items.length === 0;
    if (items.some((item) => row(row(item)?.neighbor)?.id === ownerId)) return true;
  }
  return false;
}

async function* candidates(access: Access, type: string, fields: Row) {
  for await (const page of pages(access, "graph.search", { type, fields })) {
    for (const item of itemsOf(page)) {
      const id = row(item)?.id;
      if (typeof id === "string") yield id;
    }
  }
}

export async function findFillEntity(
  access: Access,
  type: string,
  fields: Row,
  edge: KeyEdge | undefined,
  ownerId?: string,
) {
  if (!Object.keys(fields).length || ownerId?.startsWith("@local:")) return;
  let match: string | undefined;
  for await (const id of candidates(access, type, fields)) {
    if (edge && !(await matchesOwner(access, id, edge, ownerId))) continue;
    if (match) throw new Error(`Ambiguous fill lookup for ${type}`);
    match = id;
  }
  return match;
}
