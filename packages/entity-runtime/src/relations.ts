import type { Edge, RecordData, Snapshot } from "./graph.ts";
import { edgeId } from "./identity.ts";
import { sameProps, splitProvenance, string, type EntitySchema } from "./schema.ts";
const endpoints: Readonly<Record<string, readonly [readonly string[], readonly string[]]>> = {
  "code.module-folder": [["module"], ["directory"]],
  "code.contains": [
    ["repository", "directory"],
    ["directory", "file", "gitlink"],
  ],
  "code.symbol-file": [["symbol"], ["file"]],
  "code.reads-table": [["symbol"], ["table"]],
  "code.writes-table": [["file", "symbol"], ["table"]],
};
const keyRelations = new Set([
  "code.file-repository",
  "code.table-database",
  "container.contains-component",
  "code.symbol-file",
  "code.directory-repository",
  "code.database-repository",
]);
export function touching(snapshot: Snapshot, id: string, side: "fromId" | "toId"): Edge[] {
  return [...snapshot.edges.values()].filter((edge) => edge.active && edge[side] === id);
}
function matchesRule(schema: EntitySchema, side: "in" | "out", type: string, kind: string): boolean {
  return kind === schema.prefix && schema.relations[side].includes(type);
}
function validateLink(s: EntitySchema, sn: Snapshot, type: string, from: string, to: string): void {
  const [fk, tk] = [sn.nodes.get(from)?.entityType, sn.nodes.get(to)?.entityType];
  if (!fk || !tk || from === to) throw new Error("Invalid relation endpoints");
  if (!matchesRule(s, "out", type, fk) && !matchesRule(s, "in", type, tk))
    throw new Error("Relation not permitted by entity schema");
  validateDirection(type, fk, tk);
}
function validateDirection(type: string, from: string, to: string): void {
  const rule = Object.hasOwn(endpoints, type) ? endpoints[type] : undefined;
  if (rule && (!rule[0].includes(from) || !rule[1].includes(to))) {
    throw new Error("Invalid relation direction or endpoint type");
  }
}
function relationInput(schema: EntitySchema, input: RecordData) {
  const relationType = string(input["relationType"]);
  if (keyRelations.has(relationType) || schema.keyEdge?.relationType === relationType) {
    throw new Error("Key relations are set at creation");
  }
  return { relationType, fromId: string(input["fromId"]), toId: string(input["toId"]) };
}
export async function relationTarget(schema: EntitySchema, input: RecordData) {
  const { fields, prov } = splitProvenance(input, schema);
  const link = relationInput(schema, fields);
  return { link, prov, id: await edgeId(link.relationType, link.fromId, link.toId) };
}
const edgeUnchanged = (prev: Edge | undefined, active: boolean, merged: RecordData): prev is Edge =>
  active && prev?.active === true && sameProps(prev, merged, Object.keys(merged));
const mergedProv = (prov: RecordData, prev: Edge | undefined): RecordData => ({
  ...prov,
  evidence: Object.hasOwn(prov, "evidence") ? prov["evidence"] : (prev?.["evidence"] ?? null),
});
const makeEdge = (
  prev: Edge | undefined,
  l: Pick<Edge, "relationType" | "fromId" | "toId">,
  id: string,
  m: RecordData,
  meta: { updatedAt: string; updatedBy: string },
  active: boolean,
): Edge => ({
  ...(prev ?? {}),
  ...m,
  ...meta,
  ...l,
  id,
  active,
  createdAt: prev ? prev["createdAt"] : meta.updatedAt,
  version: prev ? Number(prev["version"] ?? 0) + 1 : 1,
});
export function changeRelation(
  schema: EntitySchema,
  snapshot: Snapshot,
  target: Awaited<ReturnType<typeof relationTarget>>,
  metadata: { readonly updatedAt: string; readonly updatedBy: string },
  active: boolean,
): { edge: Edge; unchanged: boolean } {
  validateLink(schema, snapshot, target.link.relationType, target.link.fromId, target.link.toId);
  const previous = snapshot.edges.get(target.id);
  if (previous && target.prov["fillMode"] === "agent" && previous["fillMode"] === "deterministic")
    return { edge: previous, unchanged: true };
  if (!active && !previous?.active) throw new Error("Active relation not found");
  const merged = mergedProv(target.prov, previous);
  if (edgeUnchanged(previous, active, merged)) return { edge: previous, unchanged: true };
  return { edge: makeEdge(previous, target.link, target.id, merged, metadata, active), unchanged: false };
}
