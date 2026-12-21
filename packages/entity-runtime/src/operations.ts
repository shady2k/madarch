import type { OperationContext, OperationSpec } from "@madarch/contract-operations";
import * as G from "./graph.ts";
import { preparePatch, resolveWithLegacy } from "./legacy-key.ts";
import { relationOpHandler, touching } from "./relations.ts";
import * as S from "./schema.ts";
import { writeHandler } from "./writes.ts";
type Direct = (i: G.RecordData, a: G.Access, c: OperationContext) => Promise<unknown>;
export type EntityQuery = (snapshot: G.Snapshot, id: string) => unknown;
const op = (rt: G.Runtime, s: S.EntitySchema, n: string, mode: "read" | "write", fn: Direct): OperationSpec => ({
  name: `${s.prefix}.${n}`,
  description: `${n} for ${s.prefix}`,
  permission: `${s.prefix}.${mode}`,
  entityKind: s.kind,
  inputSchema: { parse: (r) => S.record(r ?? {}) },
  mode,
  handler: (r, c) => fn(S.record(r), G.checkAccess(rt, c), c),
});
const full = (rt: G.Runtime, s: S.EntitySchema, n: string, fn: (i: G.RecordData, sn: G.Snapshot) => unknown) =>
  op(rt, s, n, "read", async (i, _a, c) =>
    fn(i, (await G.load(rt, c, n === "list" || n === "search" ? s.prefix : undefined)).snapshot),
  );
const readNode = async (rt: G.Runtime, a: G.Access, s: S.EntitySchema, id: string) => {
  const n = (await G.readByIds(rt.graph, a.scope, [`node:${id}`], a.signal)).nodes.get(id);
  return n?.entityType === s.prefix ? n : undefined;
};
function list(sn: G.Snapshot, s: S.EntitySchema, i: G.RecordData, q?: string) {
  const [off, lim] = [S.integer(i["offset"], 0, 0, 100000), S.integer(i["limit"], 100, 1, 500)];
  const [filters, h] = [Object.entries(S.record(i["where"] ?? {})), q?.toLowerCase()];
  const items = [...sn.nodes.values()]
    .filter((n) => n.entityType === s.prefix && filters.every(([f, v]) => Object.is(n[f], v)))
    .filter((n) => h === undefined || JSON.stringify(n).toLowerCase().includes(h))
    .sort((a, b) => a.id.localeCompare(b.id));
  return { items: items.slice(off, off + lim), total: items.length };
}
function resolve(rt: G.Runtime, s: S.EntitySchema, i: G.RecordData, a: G.Access) {
  const ro = i["ownerId"] === undefined ? undefined : S.string(i["ownerId"]);
  if (ro === undefined && s.keyEdge && !s.keyEdge.optional) return Promise.resolve(null);
  if (ro !== undefined && !s.keyEdge) throw new Error("Unexpected ownerId");
  return resolveWithLegacy(rt, a, s, i, ro);
}
function guard(id: string, expectedVersion: number, version: unknown, patch: G.RecordData) {
  if (!expectedVersion) return undefined;
  return { id, expectedVersion, observedVersion: typeof version === "number" ? version : undefined, patch };
}
async function update(rt: G.Runtime, s: S.EntitySchema, i: G.RecordData, a: G.Access, c: OperationContext) {
  const [id, requestId, patch] = [S.string(i["id"]), S.string(i["requestId"]), S.record(i["patch"])] as const;
  const expected = S.integer(i["expectedVersion"], 0, 1, Number.MAX_SAFE_INTEGER, "expectedVersion");
  const cur = await readNode(rt, a, s, id);
  const version = cur?.["version"];
  const condition = guard(id, expected, version, patch);
  if (condition && condition.observedVersion !== condition.expectedVersion)
    return G.safeApply(rt.graph, a.scope, requestId, [], a.signal, condition);
  if (!cur) throw new Error("Entity not found");
  const { fields, prov } = S.splitProvenance(patch, s);
  const patched = s.legacyKey ? await preparePatch(rt, a, s, cur, fields) : S.validateFields(s, fields, true);
  const next: G.RecordData = { ...cur, ...patched, ...prov };
  const meta = { updatedAt: rt.now(), updatedBy: c.principal.id, version: Number(version) + 1 };
  const entity = { ...next, ...meta, title: S.string(next[s.titleField]) };
  const changes = [{ kind: "node", value: entity }];
  if (condition) return G.safeApply(rt.graph, a.scope, requestId, changes, a.signal, condition);
  return G.apply(rt.graph, a, requestId, changes, { entity });
}
async function get(rt: G.Runtime, s: S.EntitySchema, a: G.Access, c: OperationContext, id: string) {
  const entity = await readNode(rt, a, s, id);
  if (!entity) return null;
  const { snapshot } = await G.load(rt, c, { edgeEndpointId: id });
  return { entity, outgoing: touching(snapshot, id, "fromId"), incoming: touching(snapshot, id, "toId") };
}
export function operationsFor(rt: G.Runtime, s: S.EntitySchema, qs: Readonly<Record<string, EntityQuery>>) {
  const d1 = { operation: `${s.prefix}.get`, idField: "id", inputField: "id", entityField: "entity" };
  const detail = { ...d1, titleField: "title", outgoingField: "outgoing", incomingField: "incoming" };
  const collection = {
    space: s.locales?.en?.space ?? "Entities",
    label: s.menu,
    columns: [s.titleField],
    detail,
    ...(s.locales ? { locales: s.locales } : {}),
  };
  const describe = () => Promise.resolve(S.schemaView(s));
  const schemaOp = { ...op(rt, s, "schema", "read", describe), description: `Describe ${s.prefix}`, handler: describe };
  const rel = (on: boolean) =>
    op(rt, s, on ? "relation.link" : "relation.unlink", "write", (i, _a, c) => relationOpHandler(rt, s, on)(i, c));
  const extra = Object.entries(qs).map(([n, q]) => full(rt, s, n, (i, sn) => q(sn, S.string(i["id"]))));
  return [
    schemaOp,
    op(rt, s, "resolve", "read", (i, a) => resolve(rt, s, i, a)),
    op(rt, s, "get", "read", (i, a, c) => get(rt, s, a, c, S.string(i["id"]))),
    { ...full(rt, s, "list", (i, sn) => list(sn, s, i)), collection },
    full(rt, s, "search", (i, sn) => list(sn, s, i, S.string(i["query"]))),
    op(rt, s, "create", "write", writeHandler(rt, s, false)),
    op(rt, s, "upsert", "write", writeHandler(rt, s, true)),
    op(rt, s, "update", "write", (i, a, c) => update(rt, s, i, a, c)),
    rel(true),
    rel(false),
    ...extra,
  ];
}
