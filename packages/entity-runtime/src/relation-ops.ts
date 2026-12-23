import type { OperationSpec } from "@madarch/contract-operations";
import { load, type Edge, type RecordData, type Runtime } from "./graph.ts";
import { createDeleteOp } from "./operations.ts";
import { checkId, relationOpHandler, type EdgeIdFn, type RelationRule } from "./relations.ts";
import { record, string } from "./schema.ts";
type ListIn = { entityId?: string; relationType?: string; direction: "out" | "in" | "both"; includeInactive: boolean };
type Opts = { readonly edgeId?: EdgeIdFn; readonly deletable?: true };
const REL_KEYS = ["requestId", "relationType", "fromId", "toId"];
const LINK_KEYS = [...REL_KEYS, "note", "evidence", "validFrom", "verifiedAt", "commitSha", "producerId", "fillMode"];
const LIST_KEYS = ["entityId", "relationType", "direction", "includeInactive"];
const DIRS = ["out", "in", "both"];
const assertKeys = (o: RecordData, ks: readonly string[]) => {
  for (const k of Object.keys(o)) if (!ks.includes(k)) throw new Error(`Unknown field: ${k}`);
};
const relTypes = ({ relations: rel, keyEdge }: RelationRule) => [
  ...new Set([...rel.out, ...rel.in, ...(keyEdge ? [keyEdge.relationType] : []), ...(rel.keyOnly ?? [])]),
];
const hitDir = (e: Edge, id: string, d: ListIn["direction"]) =>
  d === "out" ? e.fromId === id : d === "in" ? e.toId === id : e.fromId === id || e.toId === id;
const matchType = (e: Edge, i: ListIn, allowed?: readonly string[]) =>
  (!allowed || allowed.includes(e.relationType)) && (!i.relationType || e.relationType === i.relationType);
const matchEdge = (e: Edge, i: ListIn, allowed?: readonly string[]) =>
  (i.includeInactive || e.active) &&
  matchType(e, i, allowed) &&
  (i.entityId === undefined || hitDir(e, i.entityId, i.direction));
type Edges = { readonly edges: ReadonlyMap<string, Edge> };
export const filterRelations = (sn: Edges, i: ListIn, allowed?: readonly string[]) =>
  [...sn.edges.values()]
    .filter((e) => matchEdge(e, i, allowed))
    .sort((a, b) => a.relationType.localeCompare(b.relationType) || a.id.localeCompare(b.id));
export function countActiveRelations(
  sn: { readonly entities: ReadonlyMap<string, unknown>; readonly edges: ReadonlyMap<string, Edge> },
  types: readonly string[],
): Record<string, number> {
  const counts = Object.fromEntries(types.map((k) => [k, 0]));
  for (const e of sn.edges.values()) {
    const hit = sn.entities.has(e.fromId) || sn.entities.has(e.toId);
    if (e.active && Object.hasOwn(counts, e.relationType) && hit)
      counts[e.relationType] = (counts[e.relationType] ?? 0) + 1;
  }
  return counts;
}
const checkFilter = (rel: unknown, allowed: readonly string[], dir: unknown, inc: unknown) => {
  const badRel = rel !== undefined && (typeof rel !== "string" || !allowed.includes(rel));
  if (badRel || typeof dir !== "string" || !DIRS.includes(dir) || typeof inc !== "boolean")
    throw new Error("Invalid list filter");
};
function parseList(raw: unknown, allowed: readonly string[]): ListIn {
  const o = raw === undefined ? {} : record(raw);
  assertKeys(o, LIST_KEYS);
  const [rel, dir, inc] = [o["relationType"], o["direction"] ?? "both", o["includeInactive"] ?? false];
  checkFilter(rel, allowed, dir, inc);
  return {
    ...(o["entityId"] === undefined ? {} : { entityId: checkId(o["entityId"]) }),
    ...(typeof rel === "string" ? { relationType: rel } : {}),
    direction: dir as ListIn["direction"],
    includeInactive: inc as boolean,
  };
}
const parseWrite = (raw: unknown, allowed: readonly string[], keys: readonly string[]) => {
  const o = record(raw);
  assertKeys(o, keys);
  if (!allowed.includes(string(o["relationType"]))) throw new Error("Invalid relationType");
  return o;
};
type OpFn = OperationSpec["handler"];
const REL_TITLES: Readonly<Record<string, readonly [string, string]>> = {
  list: ["List relations", "Список связей"],
  link: ["Link relation", "Добавление связи"],
  unlink: ["Unlink relation", "Удаление связи"],
};
const mk = (r: RelationRule, n: string, mode: "read" | "write", p: (x: unknown) => unknown, handler: OpFn) => {
  const [en, ru] = REL_TITLES[n] ?? [n, n];
  return {
    name: `${r.prefix}.relation.${n}`,
    description: `${n} relations for ${r.prefix}`,
    locales: { en: { title: `${en} (${r.prefix})` }, ru: { title: `${ru} (${r.prefix})` } },
    permission: `${r.prefix}.${mode}`,
    ...(r.kind ? { entityKind: r.kind } : {}),
    mode,
    inputSchema: { parse: p },
    handler,
  };
};
export function createRelationOps(rt: Runtime, r: RelationRule, opts?: Opts): OperationSpec[] {
  const allowed = relTypes(r);
  const run =
    (on: boolean): OpFn =>
    (x, c) =>
      relationOpHandler(rt, r, on, opts?.edgeId)(x as RecordData, c);
  const listFn: OpFn = async (x, c) => {
    const items = filterRelations((await load(rt, c)).snapshot, x as ListIn, allowed);
    return { items, total: items.length };
  };
  return [
    ...(opts?.deletable && r.kind ? [createDeleteOp(rt, { prefix: r.prefix, kind: r.kind })] : []),
    mk(r, "list", "read", (x) => parseList(x, allowed), listFn),
    mk(r, "link", "write", (x) => parseWrite(x, allowed, LINK_KEYS), run(true)),
    mk(r, "unlink", "write", (x) => parseWrite(x, allowed, REL_KEYS), run(false)),
  ];
}
