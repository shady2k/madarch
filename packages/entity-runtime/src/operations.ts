import type { OperationContext, OperationSpec } from "@madarch/contract-operations";
import { apply, checkAccess, load, readByIds, type RecordData, type Runtime, type Snapshot } from "./graph.ts";
import { entityId } from "./identity.ts";
import { relationOpHandler, touching } from "./relations.ts";
import * as S from "./schema.ts";
import { writeHandler } from "./writes.ts";
type Access = { scope: ReturnType<Runtime["scope"]>; signal: AbortSignal };
type Direct = (i: RecordData, a: Access, c: OperationContext) => Promise<unknown>;
export type EntityQuery = (snapshot: Snapshot, id: string) => unknown;
const op = (rt: Runtime, s: S.EntitySchema, n: string, mode: "read" | "write", fn: Direct): OperationSpec => ({
  name: `${s.prefix}.${n}`,
  description: `${n} for ${s.prefix}`,
  permission: `${s.prefix}.${mode}`,
  entityKind: s.kind,
  inputSchema: { parse: (r) => S.record(r ?? {}) },
  mode,
  handler: (r, c) => fn(S.record(r), checkAccess(rt, c), c),
});
const full = (rt: Runtime, s: S.EntitySchema, n: string, fn: (i: RecordData, sn: Snapshot) => unknown) =>
  op(rt, s, n, "read", async (i, _a, c) =>
    fn(i, (await load(rt, c, n === "list" || n === "search" ? s.prefix : undefined)).snapshot),
  );
const typeNode = (sn: Snapshot, s: S.EntitySchema, id: string) => {
  const n = sn.nodes.get(id);
  return n?.entityType === s.prefix ? n : undefined;
};
const view = (sn: Snapshot, s: S.EntitySchema, id: string) => {
  const entity = typeNode(sn, s, id);
  return entity ? { entity, outgoing: touching(sn, id, "fromId"), incoming: touching(sn, id, "toId") } : null;
};
function list(sn: Snapshot, s: S.EntitySchema, i: RecordData, q?: string) {
  const [off, lim] = [S.integer(i["offset"], 0, 0, 100000), S.integer(i["limit"], 100, 1, 500)];
  const [wh, h] = [S.record(i["where"] ?? {}), q?.toLowerCase()];
  const filters = Object.entries(wh);
  const items = [...sn.nodes.values()]
    .filter((n) => n.entityType === s.prefix && filters.every(([f, v]) => Object.is(n[f], v)))
    .filter((n) => h === undefined || JSON.stringify(n).toLowerCase().includes(h))
    .sort((a, b) => a.id.localeCompare(b.id));
  return { items: items.slice(off, off + lim), total: items.length };
}
const ownerOf = (s: S.EntitySchema, raw: unknown) => {
  const ro = raw === undefined ? undefined : S.string(raw);
  if (!s.keyEdge && ro !== undefined) throw new Error("Unexpected ownerId");
  return ro;
};
const resolve =
  (rt: Runtime, s: S.EntitySchema): Direct =>
  async (i, a) => {
    const ro = ownerOf(s, i["ownerId"]);
    if (s.keyEdge && !s.keyEdge.optional && ro === undefined) return null;
    const id = await entityId(s.prefix, [...s.key.map((k) => S.string(i[k])), ro ?? null]);
    const entity = typeNode(await readByIds(rt.graph, a.scope, [`node:${id}`], a.signal), s, id);
    return entity ? { entity } : null;
  };
const update =
  (rt: Runtime, s: S.EntitySchema): Direct =>
  async (i, a, c) => {
    const id = S.string(i["id"]);
    const cur = typeNode(await readByIds(rt.graph, a.scope, [`node:${id}`], a.signal), s, id);
    if (!cur) throw new Error("Entity not found");
    const { fields, prov } = S.splitProvenance(S.record(i["patch"]), s);
    const meta = { updatedAt: rt.now(), updatedBy: c.principal.id, version: Number(cur["version"]) + 1 };
    const next: typeof cur = { ...cur, ...S.validateFields(s, fields, true), ...prov, ...meta };
    const entity = { ...next, title: S.string(next[s.titleField]) };
    return apply(rt.graph, a, S.string(i["requestId"]), [{ kind: "node", value: entity }], { entity });
  };
const get =
  (rt: Runtime, s: S.EntitySchema): Direct =>
  async (i, a, c) => {
    const id = S.string(i["id"]);
    if (!typeNode(await readByIds(rt.graph, a.scope, [`node:${id}`], a.signal), s, id)) return null;
    return view((await load(rt, c)).snapshot, s, id);
  };
export function operationsFor(rt: Runtime, s: S.EntitySchema, qs: Readonly<Record<string, EntityQuery>>) {
  const d1 = { operation: `${s.prefix}.get`, idField: "id", inputField: "id", entityField: "entity" };
  const detail = { ...d1, titleField: "title", outgoingField: "outgoing", incomingField: "incoming" };
  const collection = { space: "Entities", label: s.menu, columns: [s.titleField], detail };
  const schemaOp: OperationSpec = {
    name: `${s.prefix}.schema`,
    description: `Describe ${s.prefix}`,
    permission: `${s.prefix}.read`,
    entityKind: s.kind,
    mode: "read",
    inputSchema: { parse: (r) => S.record(r ?? {}) },
    handler: () => Promise.resolve(S.schemaView(s)),
  };
  const rel = (on: boolean) =>
    op(rt, s, on ? "relation.link" : "relation.unlink", "write", (i, _a, c) => relationOpHandler(rt, s, on)(i, c));
  const extra = Object.entries(qs).map(([n, q]) => full(rt, s, n, (i, sn) => q(sn, S.string(i["id"]))));
  return [
    schemaOp,
    op(rt, s, "resolve", "read", resolve(rt, s)),
    op(rt, s, "get", "read", get(rt, s)),
    { ...full(rt, s, "list", (i, sn) => list(sn, s, i)), collection },
    full(rt, s, "search", (i, sn) => list(sn, s, i, S.string(i["query"]))),
    op(rt, s, "create", "write", writeHandler(rt, s, false)),
    op(rt, s, "upsert", "write", writeHandler(rt, s, true)),
    op(rt, s, "update", "write", update(rt, s)),
    rel(true),
    rel(false),
    ...extra,
  ];
}
