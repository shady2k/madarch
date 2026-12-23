import type { OperationContext, OperationSpec } from "@madarch/contract-operations";
import { deleteEntity, parseDelete } from "./delete.ts";
import * as G from "./graph.ts";
import { preparePatch, readNode, resolveWithLegacy } from "./legacy-key.ts";
import { relationOpHandler, touching } from "./relations.ts";
import * as S from "./schema.ts";
import { writeHandler } from "./writes.ts";
type Direct = (i: G.RecordData, a: G.Access, c: OperationContext) => Promise<unknown>;
export type EntityQuery = (snapshot: G.Snapshot, id: string) => unknown;
type Owner = Pick<S.EntitySchema, "prefix" | "kind">;
const OP_TITLES: Readonly<Record<string, readonly [string, string]>> = {
  schema: ["Schema", "Схема"],
  resolve: ["Resolve", "Поиск по ключу"],
  get: ["Read", "Чтение"],
  list: ["List", "Список"],
  search: ["Search", "Поиск"],
  create: ["Create", "Создание"],
  upsert: ["Save", "Сохранение"],
  update: ["Update", "Изменение"],
  delete: ["Delete", "Удаление"],
  "relation.link": ["Link relation", "Добавление связи"],
  "relation.unlink": ["Unlink relation", "Удаление связи"],
};
const opLocales = (prefix: string, action: string) => {
  const [en, ru] = OP_TITLES[action] ?? [action, action];
  return { en: { title: `${en} ${prefix}` }, ru: { title: `${ru} (${prefix})` } };
};
const op = (rt: G.Runtime, s: Owner, n: string, mode: "read" | "write", fn: Direct): OperationSpec => ({
  name: `${s.prefix}.${n}`,
  description: `${n} for ${s.prefix}`,
  locales: opLocales(s.prefix, n),
  permission: `${s.prefix}.${mode}`,
  entityKind: s.kind,
  inputSchema: { parse: (r) => S.record(r ?? {}) },
  mode,
  handler: (r, c) => fn(S.record(r), G.checkAccess(rt, c), c),
});
export const createDeleteOp = (rt: G.Runtime, s: Owner): OperationSpec => ({
  ...op(rt, s, "delete", "write", deleteEntity(rt, s.prefix)),
  inputSchema: { parse: parseDelete },
  inputDescription: "Use id and version from get/list; retry unknown with identical input only.",
  inputExample: { id: "entity-id-from-get", requestId: "delete-1", expectedVersion: 1 },
});
const full = (rt: G.Runtime, s: S.EntitySchema, n: string, fn: (i: G.RecordData, sn: G.Snapshot) => unknown) =>
  op(rt, s, n, "read", async (i, _a, c) =>
    fn(i, (await G.load(rt, c, n === "list" || n === "search" ? s.prefix : undefined)).snapshot),
  );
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
  const ro = S.parseOwner(s, i["ownerId"]);
  return !ro && s.keyEdge && !s.keyEdge.optional ? Promise.resolve(null) : resolveWithLegacy(rt, a, s, i, ro);
}
const observed = (n?: G.Node) => (typeof n?.["version"] === "number" ? n["version"] : undefined);
async function update(rt: G.Runtime, s: S.EntitySchema, i: G.RecordData, a: G.Access, c: OperationContext) {
  const [id, requestId, patch] = [S.string(i["id"]), S.string(i["requestId"]), S.record(i["patch"])] as const;
  const expected = S.integer(i["expectedVersion"], 0, 1, Number.MAX_SAFE_INTEGER, "expectedVersion");
  const cur = await readNode(rt, a, s, id);
  const condition = expected ? { id, expectedVersion: expected, observedVersion: observed(cur), patch } : undefined;
  if (condition && condition.observedVersion !== condition.expectedVersion)
    return G.safeApply(rt.graph, a.scope, requestId, [], a.signal, condition);
  if (!cur) throw new Error("Entity not found");
  const { fields, prov } = S.splitProvenance(patch, s);
  const patched = s.legacyKey ? await preparePatch(rt, a, s, cur, fields) : S.validateFields(s, fields, true);
  const next: G.RecordData = { ...cur, ...patched, ...prov };
  const meta = { updatedAt: rt.now(), updatedBy: c.principal.id, version: Number(cur["version"]) + 1 };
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
const top = { idField: "id", inputField: "id", entityField: "entity", titleField: "title" };
const collection = ({ idPrefix, titleField, summaryField, locales, prefix, menu }: S.EntitySchema) => ({
  space: locales?.en?.space ?? "Entities",
  label: menu,
  idPrefix,
  columns: [titleField],
  schemaOperation: `${prefix}.schema`,
  titleField,
  summaryField,
  detail: { ...top, operation: `${prefix}.get`, outgoingField: "outgoing", incomingField: "incoming" },
  locales,
});
type Queries = Readonly<Record<string, EntityQuery>>;
export function operationsFor(rt: G.Runtime, s: S.EntitySchema, qs: Queries, deletable?: true) {
  const describe = () => Promise.resolve(S.schemaView(s));
  const rel = (on: boolean) =>
    op(rt, s, on ? "relation.link" : "relation.unlink", "write", (i, _a, c) => relationOpHandler(rt, s, on)(i, c));
  return [
    { ...op(rt, s, "schema", "read", describe), description: `Describe ${s.prefix}`, handler: describe },
    op(rt, s, "resolve", "read", (i, a) => resolve(rt, s, i, a)),
    op(rt, s, "get", "read", (i, a, c) => get(rt, s, a, c, S.string(i["id"]))),
    { ...full(rt, s, "list", (i, sn) => list(sn, s, i)), collection: collection(s) },
    full(rt, s, "search", (i, sn) => list(sn, s, i, S.string(i["query"]))),
    op(rt, s, "create", "write", writeHandler(rt, s, false)),
    op(rt, s, "upsert", "write", writeHandler(rt, s, true)),
    op(rt, s, "update", "write", (i, a, c) => update(rt, s, i, a, c)),
    ...(deletable ? [createDeleteOp(rt, s)] : []),
    rel(true),
    rel(false),
    ...Object.entries(qs).map(([n, q]) => full(rt, s, n, (i, sn) => q(sn, S.string(i["id"])))),
  ];
}
