import { readByIds, readSnapshot, type Access, type Node, type RecordData, type Runtime } from "./graph.ts";
import { entityId, keyId } from "./identity.ts";
import * as S from "./schema.ts";
async function findByKey(rt: Runtime, a: Access, s: S.EntitySchema, fields: RecordData) {
  const limit = (rt.maxPages ?? 200) * (rt.pageSize ?? 200);
  const { nodes } = await readSnapshot(rt.graph, a.scope, a.signal, 1, { nodeType: s.prefix, limit });
  for (const n of nodes.values())
    if (n.entityType === s.prefix && s.key.every((k) => Object.is(n[k], fields[k]))) return n;
  return undefined;
}
export async function readNode(rt: Runtime, a: Access, s: S.EntitySchema, id: string) {
  const entity = (await readByIds(rt.graph, a.scope, [`node:${id}`], a.signal)).nodes.get(id);
  return entity?.entityType === s.prefix ? entity : undefined;
}
async function findLegacy(rt: Runtime, a: Access, s: S.EntitySchema, fields: RecordData) {
  if (!s.legacyKey) return undefined;
  return readNode(rt, a, s, await entityId(s.prefix, [...s.legacyKey.map((k) => S.string(fields[k])), null]));
}
const usesLegacy = (s: S.EntitySchema, i: RecordData): boolean =>
  Boolean(s.legacyKey && s.key.every((k) => i[k] === undefined) && s.legacyKey.every((k) => i[k] !== undefined));
export async function resolveWithLegacy(rt: Runtime, a: Access, s: S.EntitySchema, i: RecordData, ro?: string) {
  const entity = usesLegacy(s, i) ? await findLegacy(rt, a, s, i) : await findCurrent(rt, a, s, i, ro);
  return entity ? { entity } : null;
}
async function findCurrent(rt: Runtime, a: Access, s: S.EntitySchema, fields: RecordData, owner?: string) {
  const values = s.key.map((k) => S.string(fields[k]));
  return (
    (await readNode(rt, a, s, await keyId(s, values, owner))) ?? (s.legacyKey ? findByKey(rt, a, s, fields) : undefined)
  );
}
export async function resolveWriteTarget(rt: Runtime, a: Access, s: S.EntitySchema, fields: RecordData, id: string) {
  const byKey = await findByKey(rt, a, s, fields);
  if (byKey) return { id: byKey.id, cur: byKey };
  const legacy = await findLegacy(rt, a, s, fields);
  if (legacy && s.key.some((k) => legacy[k] === undefined))
    throw new Error(`Legacy entity requires key assignment before write: ${legacy.id}`);
  return { id, cur: undefined };
}
function splitBindKeys(s: S.EntitySchema, cur: Node, fields: RecordData) {
  const entries = Object.entries(fields);
  const bind: typeof entries = [];
  const rest: typeof entries = [];
  for (const entry of entries) {
    const [key] = entry;
    (s.key.includes(key) && cur[key] === undefined ? bind : rest).push(entry);
  }
  return { bind, rest: Object.fromEntries(rest) };
}

function checkedBindings(s: S.EntitySchema, bind: ReturnType<typeof splitBindKeys>["bind"]) {
  return Object.fromEntries(
    bind.map(([key, value]) => {
      S.validateField(s, key, value);
      return [key, S.string(value)] as const;
    }),
  );
}

export async function preparePatch(rt: Runtime, a: Access, s: S.EntitySchema, cur: Node, fields: RecordData) {
  const { bind, rest } = splitBindKeys(s, cur, fields);
  const checked = S.validateFields(s, rest, true);
  if (!bind.length) return checked;
  const keys = checkedBindings(s, bind);
  const merged = { ...cur, ...keys };
  if (s.key.every((k) => merged[k] !== undefined)) {
    const hit = await findByKey(rt, a, s, merged);
    if (hit && hit.id !== cur.id) throw new Error(`Entity already exists: ${hit.id}`);
  }
  return { ...checked, ...keys };
}
