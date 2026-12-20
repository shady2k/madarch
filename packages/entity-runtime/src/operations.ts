import type { OperationContext, OperationSpec } from "@madarch/contract-operations";
import {
  apply,
  checkAccess,
  load,
  readByIds,
  type Node,
  type RecordData,
  type Runtime,
  type Snapshot,
} from "./graph.ts";
import { entityId } from "./identity.ts";
import { changeRelation, relationTarget, touching } from "./relations.ts";
import * as S from "./schema.ts";
import { writeHandler } from "./writes.ts";
type Loaded = { scope: ReturnType<Runtime["scope"]>; signal: AbortSignal; snapshot: Snapshot };
type Handler = (i: RecordData, a: Loaded, c: OperationContext) => unknown;
type DirectHandler = (i: RecordData, a: Omit<Loaded, "snapshot">, c: OperationContext) => Promise<unknown>;
export type EntityQuery = (snapshot: Snapshot, id: string) => unknown;
const opSpec = (
  rt: Runtime,
  s: S.EntitySchema,
  n: string,
  mode: "read" | "write",
  fn: DirectHandler,
): OperationSpec => ({
  name: `${s.prefix}.${n}`,
  description: `${n} for ${s.prefix}`,
  permission: `${s.prefix}.${mode}`,
  entityKind: s.kind,
  inputSchema: { parse: (r) => S.record(r ?? {}) },
  mode,
  handler: (r, c) => fn(S.record(r), checkAccess(rt, c), c),
});
const fullOp = (rt: Runtime, s: S.EntitySchema, n: string, mode: "read" | "write", fn: Handler) =>
  opSpec(rt, s, n, mode, async (i, _a, c) => fn(i, await load(rt, c), c));
const typeNode = (sn: Snapshot, s: S.EntitySchema, id: string): Node | undefined => {
  const n = sn.nodes.get(id);
  return n?.entityType === s.prefix ? n : undefined;
};
const entityView = (sn: Snapshot, s: S.EntitySchema, id: string) => {
  const entity = typeNode(sn, s, id);
  return entity ? { entity, outgoing: touching(sn, id, "fromId"), incoming: touching(sn, id, "toId") } : null;
};
function list(sn: Snapshot, s: S.EntitySchema, i: RecordData, q?: string) {
  const [off, lim, wh, h] = [
    S.integer(i["offset"], 0, 0, 100000),
    S.integer(i["limit"], 100, 1, 500),
    S.record(i["where"] ?? {}),
    q?.toLowerCase(),
  ];
  const ok = (n: Node) => n.entityType === s.prefix && Object.entries(wh).every(([f, v]) => Object.is(n[f], v));
  const items = [...sn.nodes.values()]
    .filter((n) => ok(n) && (h === undefined || JSON.stringify(n).toLowerCase().includes(h)))
    .sort((a, b) => a.id.localeCompare(b.id));
  return { items: items.slice(off, off + lim), total: items.length };
}
async function resolveKeyId(s: S.EntitySchema, i: RecordData): Promise<string | undefined> {
  const ro = i["ownerId"] === undefined ? undefined : S.string(i["ownerId"]);
  if (!s.keyEdge && ro !== undefined) throw new Error("Unexpected ownerId");
  if (s.keyEdge && !s.keyEdge.optional && ro === undefined) return undefined;
  return entityId(s.prefix, [...s.key.map((k) => S.string(i[k])), ro ?? null]);
}
const resolveHandler =
  (rt: Runtime, s: S.EntitySchema): DirectHandler =>
  async (i, a) => {
    const id = await resolveKeyId(s, i);
    if (!id) return null;
    const entity = typeNode(await readByIds(rt.graph, a.scope, [`node:${id}`], a.signal), s, id);
    return entity ? { entity } : null;
  };
const updateHandler =
  (rt: Runtime, s: S.EntitySchema): DirectHandler =>
  async (i, a, c) => {
    const id = S.string(i["id"]);
    const cur = typeNode(await readByIds(rt.graph, a.scope, [`node:${id}`], a.signal), s, id);
    if (!cur) throw new Error("Entity not found");
    const { fields, prov } = S.splitProvenance(S.record(i["patch"]), s);
    const next: Node = {
      ...cur,
      ...S.validateFields(s, fields, true),
      ...prov,
      updatedAt: rt.now(),
      updatedBy: c.principal.id,
      version: Number(cur["version"]) + 1,
    };
    const entity: Node = { ...next, title: S.string(next[s.titleField]) };
    return apply(rt.graph, a, S.string(i["requestId"]), [{ kind: "node", value: entity }], { entity });
  };
const relHandler =
  (rt: Runtime, s: S.EntitySchema, active: boolean): DirectHandler =>
  async (i, a, c) => {
    const t = await relationTarget(s, i);
    const sn = await readByIds(
      rt.graph,
      a.scope,
      [`node:${t.link.fromId}`, `node:${t.link.toId}`, `edge:${t.id}`],
      a.signal,
    );
    const { edge, unchanged } = changeRelation(s, sn, t, { updatedAt: rt.now(), updatedBy: c.principal.id }, active);
    return unchanged
      ? { outcome: "committed" as const, value: { relation: edge, unchanged: true } }
      : apply(rt.graph, a, S.string(i["requestId"]), [{ kind: "edge", value: edge }], { relation: edge });
  };
const colSpec = (rt: Runtime, s: S.EntitySchema): OperationSpec => ({
  ...fullOp(rt, s, "list", "read", (i, { snapshot }) => list(snapshot, s, i)),
  collection: {
    space: "Entities",
    label: s.menu,
    columns: [s.titleField],
    detail: {
      operation: `${s.prefix}.get`,
      idField: "id",
      inputField: "id",
      entityField: "entity",
      titleField: "title",
      outgoingField: "outgoing",
      incomingField: "incoming",
    },
  },
});
export function operationsFor(rt: Runtime, s: S.EntitySchema, qs: Readonly<Record<string, EntityQuery>>) {
  const schemaOp: OperationSpec = {
    name: `${s.prefix}.schema`,
    description: `Describe ${s.prefix}`,
    permission: `${s.prefix}.read`,
    entityKind: s.kind,
    mode: "read",
    inputSchema: { parse: (r: unknown) => S.record(r ?? {}) },
    handler: () => Promise.resolve(S.schemaView(s)),
  };
  return [
    schemaOp,
    opSpec(rt, s, "resolve", "read", resolveHandler(rt, s)),
    fullOp(rt, s, "get", "read", (i, { snapshot }) => entityView(snapshot, s, S.string(i["id"]))),
    colSpec(rt, s),
    fullOp(rt, s, "search", "read", (i, { snapshot }) => list(snapshot, s, i, S.string(i["query"]))),
    opSpec(rt, s, "create", "write", writeHandler(rt, s, false)),
    opSpec(rt, s, "upsert", "write", writeHandler(rt, s, true)),
    opSpec(rt, s, "update", "write", updateHandler(rt, s)),
    opSpec(rt, s, "relation.link", "write", relHandler(rt, s, true)),
    opSpec(rt, s, "relation.unlink", "write", relHandler(rt, s, false)),
    ...Object.entries(qs).map(([n, q]) =>
      fullOp(rt, s, n, "read", (i, { snapshot }) => q(snapshot, S.string(i["id"]))),
    ),
  ];
}
