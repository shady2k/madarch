import { readByIds, readSnapshot, type Node, type RecordData, type Runtime } from "./graph.ts";
import { entityId, keyId } from "./identity.ts";
import * as S from "./schema.ts";

type Access = { scope: ReturnType<Runtime["scope"]>; signal: AbortSignal };

const hasMissingKey = (s: S.EntitySchema, node: Node): boolean =>
  Boolean(s.legacyKey && s.key.some((k) => node[k] === undefined));

const matchesKey = (s: S.EntitySchema, node: Node, fields: RecordData): boolean =>
  s.key.every((k) => Object.is(node[k], fields[k]));

async function findByKey(rt: Runtime, a: Access, s: S.EntitySchema, fields: RecordData) {
  const limit = (rt.maxPages ?? 200) * (rt.pageSize ?? 200);
  const sn = await readSnapshot(rt.graph, a.scope, a.signal, 1, { nodeType: s.prefix, limit });
  for (const node of sn.nodes.values()) {
    if (node.entityType === s.prefix && matchesKey(s, node, fields)) return node;
  }
  return undefined;
}

async function findLegacy(rt: Runtime, a: Access, s: S.EntitySchema, fields: RecordData) {
  if (!s.legacyKey) return undefined;
  const id = await entityId(s.prefix, [...s.legacyKey.map((k) => S.string(fields[k])), null]);
  const node = (await readByIds(rt.graph, a.scope, [`node:${id}`], a.signal)).nodes.get(id);
  return node?.entityType === s.prefix ? node : undefined;
}

const usesLegacy = (s: S.EntitySchema, i: RecordData): boolean =>
  Boolean(s.legacyKey && s.key.every((k) => i[k] === undefined) && s.legacyKey.every((k) => i[k] !== undefined));

export async function resolveWithLegacy(rt: Runtime, a: Access, s: S.EntitySchema, i: RecordData, ro?: string) {
  if (usesLegacy(s, i)) {
    const entity = await findLegacy(rt, a, s, i);
    return entity ? { entity } : null;
  }
  const vals = s.key.map((k) => S.string(i[k]));
  const id = await keyId(s, vals, ro);
  const node = (await readByIds(rt.graph, a.scope, [`node:${id}`], a.signal)).nodes.get(id);
  if (node?.entityType === s.prefix) return { entity: node };
  const entity = s.legacyKey ? await findByKey(rt, a, s, i) : undefined;
  return entity ? { entity } : null;
}

export async function resolveWriteTarget(rt: Runtime, a: Access, s: S.EntitySchema, fields: RecordData, id: string) {
  const byKey = await findByKey(rt, a, s, fields);
  if (byKey) return { id: byKey.id, cur: byKey };
  const legacy = await findLegacy(rt, a, s, fields);
  if (legacy && hasMissingKey(s, legacy)) {
    throw new Error(`Legacy entity requires key assignment before write: ${legacy.id}`);
  }
  return { id, cur: undefined };
}

function splitBindKeys(s: S.EntitySchema, cur: Node, fields: RecordData) {
  const bind: Record<string, unknown> = {};
  const rest: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (s.key.includes(k) && cur[k] === undefined) bind[k] = v;
    else rest[k] = v;
  }
  return { bind, rest };
}

export async function preparePatch(rt: Runtime, a: Access, s: S.EntitySchema, cur: Node, fields: RecordData) {
  const { bind, rest } = splitBindKeys(s, cur, fields);
  const checked = S.validateFields(s, rest, true);
  if (!Object.keys(bind).length) return checked;
  for (const [k, v] of Object.entries(bind)) {
    S.validateField(s, k, v);
    S.string(v);
  }
  const merged = { ...cur, ...bind };
  if (s.key.every((k) => merged[k] !== undefined)) {
    const hit = await findByKey(rt, a, s, merged);
    if (hit && hit.id !== cur.id) throw new Error(`Entity already exists: ${hit.id}`);
  }
  return { ...checked, ...bind };
}
