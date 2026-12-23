type Row = Readonly<Record<string, unknown>>;
interface Entry {
  readonly fields: Row;
  readonly evidence: Row;
}
export interface Snapshot {
  readonly nodes: Map<string, Entry>;
  readonly edges: Map<string, Entry>;
}
export function record(value: unknown): Row {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Row) : {};
}
function sourceField(value: unknown): unknown {
  return typeof value === "string" ? value : undefined;
}
function provenance(fields: Row): Row {
  const explicit = record(fields.evidence);
  return {
    ...Object.fromEntries(
      ["path", "lineStart"].filter((key) => Object.hasOwn(explicit, key)).map((key) => [key, explicit[key]]),
    ),
    source: explicit.source ?? fields.source ?? sourceField(fields.evidence) ?? "unknown",
    commitSha: explicit.commitSha ?? fields.commitSha ?? null,
    verifiedAt: explicit.verifiedAt ?? fields.verifiedAt ?? null,
  };
}
export function withoutEvidence(fields: Row): Row {
  return Object.fromEntries(Object.entries(fields).filter(([key]) => key !== "evidence"));
}
function evidence(row: Row, fields: Row): Row {
  return {
    supportId: row.id ?? null,
    validFrom: row.validFrom ?? null,
    revokedAt: row.revokedAt ?? null,
    ...provenance(fields),
  };
}
function fold(targets: ReturnType<typeof buckets>, raw: unknown): void {
  const row = record(raw);
  const fact = record(row.fact ?? raw);
  const fields = record(fact.value);
  if (typeof fields.id !== "string") return;
  const target = targets.get(fact.kind);
  if (!target) return;
  const previous = target.get(fields.id);
  if (Number(fields.version ?? 0) < Number(previous?.fields.version ?? 0)) return;
  target.set(fields.id, { fields, evidence: evidence(row, fields) });
}
const buckets = (snapshot: Snapshot) =>
  new Map<unknown, Snapshot["nodes"]>([
    ["node", snapshot.nodes],
    ["edge", snapshot.edges],
  ]);
const typeOf = (n: Entry) => {
  const t = n.fields.entityType ?? n.fields.kind;
  return typeof t === "string" ? t : "";
};
const pruneNodes = (nodes: Snapshot["nodes"], keep?: ReadonlySet<string>) => {
  if (keep) for (const [id, n] of nodes) if (!keep.has(typeOf(n))) nodes.delete(id);
};
const pruneEdges = (snapshot: Snapshot, keep?: ReadonlySet<string>) => {
  const connected = (f: Row) => snapshot.nodes.has(String(f.fromId)) && snapshot.nodes.has(String(f.toId));
  for (const [id, e] of snapshot.edges)
    if (e.fields.active === false || (keep && !connected(e.fields))) snapshot.edges.delete(id);
};
export function snapshotOf(items: readonly unknown[], allowed?: readonly string[]): Snapshot {
  const snapshot: Snapshot = { nodes: new Map(), edges: new Map() };
  const targets = buckets(snapshot);
  for (const item of items) fold(targets, item);
  const keep = allowed && !allowed.includes("*") ? new Set(allowed) : undefined;
  pruneNodes(snapshot.nodes, keep);
  pruneEdges(snapshot, keep);
  return snapshot;
}
export function findNode(snapshot: Snapshot, id: string): Entry | undefined {
  const direct = snapshot.nodes.get(id);
  if (direct) return direct;
  const hits = [...snapshot.nodes.values()].filter(({ fields }) => fields.key === id);
  if (hits.length > 1) throw new Error("Ambiguous node key");
  return hits[0];
}

export function summary({ fields }: Entry) {
  return {
    id: fields.id,
    type: fields.entityType ?? fields.kind ?? "unknown",
    key: fields.key ?? null,
    title: fields.title ?? fields.name ?? fields.path ?? fields.id,
  };
}
