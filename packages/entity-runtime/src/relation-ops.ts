import type { OperationSpec } from "@madarch/contract-operations";
import { load, type Edge, type RecordData, type Runtime } from "./graph.ts";
import { createDeleteOp } from "./operations.ts";
import { compareRelationOrder, relationOpHandler, type EdgeIdFn, type RelationRule } from "./relations.ts";
import { relationInputs, relationTypes } from "./relation-inputs.ts";
type ListIn = { entityId?: string; relationType?: string; direction: "out" | "in" | "both"; includeInactive: boolean };
type Opts = { readonly edgeId?: EdgeIdFn; readonly deletable?: true };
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
    .sort(
      (a, b) => a.relationType.localeCompare(b.relationType) || compareRelationOrder(a, b) || a.id.localeCompare(b.id),
    );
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
type OpFn = OperationSpec["handler"];
const REL_TITLES: Readonly<Record<string, readonly [string, string]>> = {
  list: ["List relations", "Список связей"],
  link: ["Link relation", "Добавление связи"],
  unlink: ["Unlink relation", "Удаление связи"],
};
const mk = (
  r: RelationRule,
  n: string,
  mode: "read" | "write",
  inputSchema: OperationSpec["inputSchema"],
  handler: OpFn,
) => {
  const [en, ru] = REL_TITLES[n] ?? [n, n];
  return {
    name: `${r.prefix}.relation.${n}`,
    description: `${n} relations for ${r.prefix}`,
    locales: { en: { title: `${en} (${r.prefix})` }, ru: { title: `${ru} (${r.prefix})` } },
    permission: `${r.prefix}.${mode}`,
    ...(r.kind ? { entityKind: r.kind, entityType: r.prefix } : {}),
    mode,
    inputSchema,
    handler,
  };
};
export function createRelationOps(rt: Runtime, r: RelationRule, opts?: Opts): OperationSpec[] {
  const allowed = relationTypes(r);
  const inputs = relationInputs(r);
  const run =
    (on: boolean): OpFn =>
    (x, c) =>
      relationOpHandler(rt, r, on, opts?.edgeId)(x as RecordData, c);
  const listFn: OpFn = async (x, c) => {
    const input = x as Partial<ListIn>;
    const items = filterRelations(
      (await load(rt, c)).snapshot,
      { ...input, direction: input.direction ?? "both", includeInactive: input.includeInactive ?? false },
      allowed,
    );
    return { items, total: items.length };
  };
  return [
    ...(opts?.deletable && r.kind ? [createDeleteOp(rt, { prefix: r.prefix, kind: r.kind })] : []),
    mk(r, "list", "read", inputs.list, listFn),
    mk(r, "link", "write", inputs.link, run(true)),
    mk(r, "unlink", "write", inputs.unlink, run(false)),
  ];
}
