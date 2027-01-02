import {
  decodeGraphReadRow,
  publicGraphTitle,
  type GraphRow,
  type GraphValue,
  type Page,
} from "@madarch/contract-graph";

type Row = GraphRow;
type Fields = Row & { readonly id: string };
export interface Entry {
  readonly fields: Fields;
  readonly evidence: Row;
}
export interface Snapshot {
  readonly nodes: Map<string, Entry>;
  readonly edges: Map<string, Entry>;
}
export function record(value: GraphValue | undefined): Row {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function stringField(value: GraphValue | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}
function provenance(fields: Row): Row {
  const explicit = record(fields.evidence);
  return {
    ...Object.fromEntries(
      ["path", "lineStart"].filter((key) => Object.hasOwn(explicit, key)).map((key) => [key, explicit[key]]),
    ),
    source: explicit.source ?? fields.source ?? stringField(fields.evidence) ?? "unknown",
    commitSha: explicit.commitSha ?? fields.commitSha ?? null,
    verifiedAt: explicit.verifiedAt ?? fields.verifiedAt ?? null,
  };
}
export function withoutEvidence(fields: Row): Row {
  return Object.fromEntries(Object.entries(fields).filter(([key]) => key !== "evidence"));
}
function evidence(row: Partial<Pick<Row, "id" | "validFrom" | "revokedAt">>, fields: Row): Row {
  return {
    supportId: row.id ?? null,
    validFrom: row.validFrom ?? null,
    revokedAt: row.revokedAt ?? null,
    ...provenance(fields),
  };
}
function fold(snapshot: Snapshot, raw: Page["items"][number]): void {
  const row = decodeGraphReadRow(raw);
  if (!row) return;
  const { kind, value: fields } = row.fact;
  const target = kind === "node" ? snapshot.nodes : snapshot.edges;
  const previous = target.get(fields.id);
  if (Number(fields.version ?? 0) < Number(previous?.fields.version ?? 0)) return;
  target.set(fields.id, { fields, evidence: evidence(row, fields) });
}
function pruneNodes(nodes: Snapshot["nodes"], keep: Set<string>): void {
  for (const [id, n] of nodes) {
    const t = n.fields.entityType ?? n.fields.kind;
    if (typeof t !== "string" || !keep.has(t)) nodes.delete(id);
  }
}
function pruneEdges(snapshot: Snapshot, keep?: Set<string>): void {
  for (const [id, e] of snapshot.edges) {
    const ends = [e.fields.fromId, e.fields.toId].every((x) => typeof x === "string" && snapshot.nodes.has(x));
    if (e.fields.active === false || (keep && !ends)) snapshot.edges.delete(id);
  }
}
export function snapshotOf(items: Page["items"], allowed?: readonly string[]): Snapshot {
  const snapshot: Snapshot = { nodes: new Map(), edges: new Map() };
  for (const item of items) fold(snapshot, item);
  const keep = allowed && !allowed.includes("*") ? new Set(allowed) : undefined;
  if (keep) pruneNodes(snapshot.nodes, keep);
  pruneEdges(snapshot, keep);
  return snapshot;
}

function nodeKey(fields: Row): GraphValue {
  return fields.key ?? fields.identifier ?? null;
}

export function findNode(snapshot: Snapshot, id: string): Entry | undefined {
  const direct = snapshot.nodes.get(id);
  if (direct) return direct;
  const hits = [...snapshot.nodes.values()].filter(({ fields }) => nodeKey(fields) === id);
  if (hits.length > 1) throw new Error("Ambiguous node key");
  return hits[0];
}

export function summary({ fields }: Entry) {
  const type = stringField(fields.entityType) ?? stringField(fields.kind) ?? "unknown";
  const title = stringField(fields.title) ?? stringField(fields.name) ?? stringField(fields.path) ?? fields.id;
  return {
    id: fields.id,
    type,
    key: nodeKey(fields),
    title: publicGraphTitle(type, title, fields.text),
  };
}
