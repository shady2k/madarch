import {
  entityBaseAttributes,
  operationActor,
  type EntityWriteAction,
  type OperationContext,
  type OperationSpec,
} from "@madarch/contract-operations";
import { deleteEntity } from "./delete.ts";
import { entityDeleteInput, entityInputs, entityReadInput, entityReconcileInput } from "./entity-inputs.ts";
import { edgeId, entityId, keyOwner, keyRelationAtId } from "./identity.ts";
import { buildNodeListQuery } from "./list-query.ts";
import { relationInputs } from "./relation-inputs.ts";
import * as G from "./graph.ts";
import { preparePatch, readNode, resolveWithLegacy } from "./legacy-key.ts";
import { relationBatch, relationOpHandler, touching } from "./relations.ts";
import * as S from "./schema.ts";
import { assertHumanTitle } from "./title.ts";
import { writeBatch, writeHandler } from "./writes.ts";
type Direct = (i: G.RecordData, a: G.Access, c: OperationContext) => Promise<object | null>;
export type EntityQuery = (snapshot: G.Snapshot, id: string) => object | null;
type Owner = Pick<S.EntitySchema, "prefix" | "kind" | "keyEdge" | "locales">;
const OP_TITLES: Readonly<Record<string, readonly [string, string]>> = {
  schema: ["Schema", "Схема"],
  resolve: ["Resolve", "Поиск по ключу"],
  get: ["Read", "Чтение"],
  list: ["List", "Список"],
  search: ["Search", "Поиск"],
  create: ["Create", "Создание"],
  upsert: ["Save", "Сохранение"],
  update: ["Update", "Изменение"],
  confirm: ["Confirm version", "Подтвердить версию"],
  reconcile: ["Reconcile owner", "Привязать владельца"],
  delete: ["Delete", "Удаление"],
  "upsert-batch": ["Save batch", "Сохранение пакета"],
  "relation.list": ["List relations", "Список связей"],
  "relation.link-batch": ["Link batch", "Добавление пакета связей"],
  "relation.link": ["Link relation", "Добавление связи"],
  "relation.unlink": ["Unlink relation", "Удаление связи"],
};
export const opLocales = (locales: Owner["locales"], action: string) => {
  const [en, ru] = OP_TITLES[action] ?? ["Read", "Чтение"];
  const enType = locales?.en?.title;
  const ruType = locales?.ru?.title;
  return {
    en: { title: enType ? `${en} (${enType})` : en },
    ru: { title: ruType ? `${ru} (${ruType})` : ru },
  };
};
function journalRecordTarget(c: OperationContext, id: G.RecordData[string], type: string) {
  if (typeof id === "string") c.journalTarget?.({ kind: "object", id, entityType: type });
}
const op = (
  rt: G.Runtime,
  s: Owner,
  n: string,
  mode: "read" | "write",
  inputSchema: OperationSpec["inputSchema"],
  fn: Direct,
): OperationSpec => ({
  name: `${s.prefix}.${n}`,
  description: `${n} for ${s.prefix}`,
  locales: opLocales(s.locales, n),
  permission: `${s.prefix}.${mode}`,
  entityKind: s.kind,
  entityType: s.prefix,
  inputSchema,
  ...(["create", "upsert", "upsert-batch", "update"].includes(n)
    ? { inputDescription: `Pass JSON matching inputSchema. For field guidance, run madarch invoke ${s.prefix}.schema.` }
    : {}),
  mode,
  handler: (r, c) => {
    const a = G.checkAccess(rt, c);
    const input = S.record(r);
    if (n === "get" || n === "update" || n === "delete") journalRecordTarget(c, input.id, s.prefix);
    return fn(input, a, c);
  },
});
export const createDeleteOp = (rt: G.Runtime, s: Owner): EntityOperationSpec => ({
  ...op(rt, s, "delete", "write", entityDeleteInput, deleteEntity(rt, s)),
  recordAction: "delete",
  inputDescription: "Use id and version from get/list; retry unknown with identical input only.",
  inputExample: { id: "entity-id-from-get", requestId: "delete-1", expectedVersion: 1 },
});
const full = (
  rt: G.Runtime,
  s: S.EntitySchema,
  n: string,
  inputSchema: OperationSpec["inputSchema"],
  fn: (i: G.RecordData, sn: G.Snapshot) => object | null,
  nodeType?: string,
) => op(rt, s, n, "read", inputSchema, async (i, _a, c) => fn(i, (await G.load(rt, c, nodeType)).snapshot));
export interface ReadViewSpec {
  readonly idPrefix?: string;
  readonly summaryField?: string;
}

function readSummary(s: ReadViewSpec, rec: G.RecordData) {
  return s.summaryField ? (rec[s.summaryField] ?? null) : (rec["summary"] ?? null);
}

function readConfirmation({ confirmation, version }: G.RecordData) {
  return typeof version === "number" &&
    Number.isSafeInteger(version) &&
    G.isRecord(confirmation) &&
    confirmation["version"] === version
    ? { confirmation }
    : {};
}

export function readView(s: ReadViewSpec, rec: G.RecordData) {
  const { confirmation, ...fields } = rec;
  return {
    ...fields,
    ...readConfirmation({ confirmation, version: rec["version"] }),
    shortId: s.idPrefix ? (rec["identifier"] ?? null) : null,
    summary: readSummary(s, rec),
    createdBy: rec["createdBy"] ?? null,
  };
}
function readEntityView(s: S.EntitySchema, rec: G.RecordData) {
  const view = readView(s, rec);
  if (!s.fields[s.titleField]?.nullable) return view;
  return { ...view, title: S.resolveEntityTitle(s, rec) };
}
function list(sn: G.Snapshot, s: S.EntitySchema, i: G.RecordData, q?: string) {
  const [off, lim] = [S.integer(i["offset"], 0, 0, Number.MAX_SAFE_INTEGER), S.integer(i["limit"], 100, 1, 500)];
  const [filters, h] = [Object.entries(S.record(i["where"] ?? {})), q?.toLowerCase()];
  const items = [...sn.nodes.values()]
    .filter((n) => n.entityType === s.prefix && filters.every(([f, v]) => Object.is(n[f], v)))
    .filter((n) => h === undefined || JSON.stringify(n).toLowerCase().includes(h))
    .sort((a, b) => a.id.localeCompare(b.id));
  return { items: items.slice(off, off + lim).map((item) => readEntityView(s, item)), total: items.length };
}
// List clients sort by read-view columns, while the graph reads raw facts.
function sortStoredFields(s: ReadViewSpec, query: ReturnType<typeof buildNodeListQuery>) {
  const { sort } = query;
  if (!sort) return query;
  const aliases = new Map([
    ["shortId", s.idPrefix ? "identifier" : undefined],
    ["summary", s.summaryField],
  ]);
  const field = aliases.get(sort.field);
  return field ? { ...query, sort: { ...sort, field } } : query;
}
async function listPaged(rt: G.Runtime, s: S.EntitySchema, i: G.RecordData, a: G.Access, c: OperationContext) {
  if (!permitsEntityType(c.principal.types, s.prefix)) return { items: [], total: 0 };
  if (rt.graph.queryNodes) {
    const query = buildNodeListQuery(s.prefix, i);
    const { items, total } = await G.readNodePage(rt.graph, a, sortStoredFields(s, query), (node) =>
      readEntityView(s, node),
    );
    return { items, total };
  }
  const { snapshot } = await G.load(rt, c, s.prefix);
  return list(snapshot, s, i);
}
const ownerPair = (keyEdge: NonNullable<S.EntitySchema["keyEdge"]>, id: string, owner: string) =>
  keyEdge.side === "from" ? ([id, owner] as const) : ([owner, id] as const);

async function resolveReconciledLegacy(rt: G.Runtime, s: S.EntitySchema, i: G.RecordData, a: G.Access, ro: string) {
  const keyEdge = s.keyEdge;
  if (!s.legacyUnscopedId || !keyEdge) return null;
  const legacyId = await entityId(s.prefix, [...s.key.map((k) => S.string(i[k])), null]);
  const eid = await edgeId(keyEdge.relationType, ...ownerPair(keyEdge, legacyId, ro));
  const snap = await G.readByIds(rt.graph, a.scope, [`node:${legacyId}`, `edge:${eid}`], a.signal);
  const legacy = snap.nodes.get(legacyId);
  return legacy?.entityType === s.prefix && legacy["reconciledOwnerId"] === ro && snap.edges.get(eid)?.active
    ? { entity: legacy }
    : null;
}

async function resolve(rt: G.Runtime, s: S.EntitySchema, i: G.RecordData, a: G.Access) {
  const ro = S.parseOwner(s, i["ownerId"]);
  if (!ro && s.keyEdge && !s.keyEdge.optional) return null;
  const hit = await resolveWithLegacy(rt, a, s, i, ro);
  return hit ?? (ro ? resolveReconciledLegacy(rt, s, i, a, ro) : null);
}
const observed = (n?: G.Node) => (typeof n?.["version"] === "number" ? n["version"] : undefined);
function updateCondition(
  s: S.EntitySchema,
  id: string,
  expected: number,
  cur: G.Node | undefined,
  patch: G.RecordData,
) {
  const observedVersion = observed(cur);
  if (expected) return { id, expectedVersion: expected, observedVersion, patch };
  if (s.statusSnapshot && observedVersion !== undefined) {
    return { id, expectedVersion: observedVersion, observedVersion, patch };
  }
  return undefined;
}
async function update(rt: G.Runtime, s: S.EntitySchema, i: G.RecordData, a: G.Access, c: OperationContext) {
  const [id, requestId, patch] = [S.string(i["id"]), S.string(i["requestId"]), S.record(i["patch"])] as const;
  const expected = S.integer(i["expectedVersion"], 0, 1, Number.MAX_SAFE_INTEGER, "expectedVersion");
  const cur = await readNode(rt, a, s, id);
  const condition = updateCondition(s, id, expected, cur, patch);
  if (condition && condition.observedVersion !== condition.expectedVersion)
    return G.safeApply(rt.graph, a.scope, requestId, [], a.signal, condition);
  if (!cur) throw new Error("Entity not found");
  const { fields, prov } = S.splitProvenance(patch, s);
  const patched = s.legacyKey ? await preparePatch(rt, a, s, cur, fields) : S.validateFields(s, fields, true);
  if (Object.hasOwn(patched, s.titleField)) assertHumanTitle(s, patched[s.titleField]);
  const next: G.RecordData = { ...cur, ...patched, ...prov };
  S.checkStatusSnapshot(s, next, cur);
  const meta = { updatedAt: rt.now(), updatedBy: operationActor(c), version: Number(cur["version"]) + 1 };
  const entity = { ...next, ...meta, title: S.nextStoredTitle(s, next, fields, cur) };
  const changes = [{ kind: "node", value: entity }];
  if (condition) return G.safeApply(rt.graph, a.scope, requestId, changes, a.signal, condition);
  return G.apply(rt.graph, a, requestId, changes, { entity });
}
function permitsEntityType(types: OperationContext["principal"]["types"], prefix: string) {
  return !types || types.includes("*") || types.includes(prefix);
}
function requireConfirmationAccess(c: OperationContext, prefix: string) {
  if (!permitsEntityType(c.principal.types, prefix)) throw new Error("Forbidden");
  if (
    c.runPrincipal ||
    [c.audit?.actor.kind, c.audit?.causedBy?.actor.kind].some((kind) => kind === "agent" || kind === "automation")
  )
    throw new Error("Forbidden");
}
async function confirm(rt: G.Runtime, s: S.EntitySchema, i: G.RecordData, a: G.Access, c: OperationContext) {
  const id = S.string(i["id"]);
  const expectedVersion = S.integer(i["expectedVersion"], 0, 1, Number.MAX_SAFE_INTEGER, "expectedVersion");
  const requestId = S.string(i["requestId"]);
  requireConfirmationAccess(c, s.prefix);
  const current = await readNode(rt, a, s, id);
  const observedVersion = observed(current);
  const condition = { id, expectedVersion, observedVersion, patch: { confirm: true } };
  // Confirmation records a review of this content version without changing its provenance.
  const confirmation = { version: expectedVersion, by: c.principal.id, at: rt.now() };
  const changes =
    current && observedVersion === expectedVersion ? [{ kind: "node", value: { ...current, confirmation } }] : [];
  const { outcome, conflict } = await G.safeApply(rt.graph, a.scope, requestId, changes, a.signal, condition);
  if (outcome === "committed" && current && c.inEntityWriteTransaction)
    return { outcome, value: { entity: { ...current, confirmation } } };
  return conflict ? { outcome, conflict } : { outcome };
}
function conflictingOwnerEdge(s: S.EntitySchema, edges: readonly G.Edge[], id: string, ownerId: string): boolean {
  const keyEdge = s.keyEdge;
  if (!keyEdge) return false;
  return edges.some((edge) => {
    if (!edge.active || edge.relationType !== keyEdge.relationType) return false;
    const isMatch = keyEdge.side === "from" ? edge.fromId === id : edge.toId === id;
    const target = keyEdge.side === "from" ? edge.toId : edge.fromId;
    return isMatch && target !== ownerId;
  });
}
async function loadLegacyTarget(
  rt: G.Runtime,
  s: S.EntitySchema,
  keyEdge: NonNullable<S.EntitySchema["keyEdge"]>,
  a: G.Access,
  id: string,
  ownerId: string,
  expectedVersion: number,
) {
  const snap = await G.readByIds(rt.graph, a.scope, [`node:${id}`, `node:${ownerId}`], a.signal);
  const cur = snap.nodes.get(id);
  if (!cur || cur.entityType !== s.prefix) throw new Error(`Legacy entity not found: ${id}`);
  if (cur["version"] !== expectedVersion) throw new Error(`Version conflict: ${id}`);
  const key = s.key.map((k) => cur[k]);
  if (!key.every((part) => typeof part === "string") || id !== (await entityId(s.prefix, [...key, null])))
    throw new Error(`Entity is not an unscoped legacy record: ${id}`);
  const owner = keyOwner(snap, keyEdge, ownerId);
  if (!owner) throw new Error(`Expected a ${keyEdge.target} owner for ${keyEdge.relationType}`);
  return { cur, owner };
}

async function reconcileOwner(rt: G.Runtime, s: S.EntitySchema, i: G.RecordData, a: G.Access, c: OperationContext) {
  const keyEdge = s.keyEdge;
  if (!s.legacyUnscopedId || !keyEdge) throw new Error("Entity does not support legacy owner reconciliation");
  const [id, requestId, ownerId] = [S.string(i["id"]), S.string(i["requestId"]), S.string(i["ownerId"])] as const;
  const expectedVersion = S.integer(i["expectedVersion"], 0, 1, Number.MAX_SAFE_INTEGER, "expectedVersion");
  const { cur, owner } = await loadLegacyTarget(rt, s, keyEdge, a, id, ownerId, expectedVersion);
  const { snapshot: edgeSnap } = await G.load(rt, c, { edgeEndpointId: id });
  const liveEdges = [...touching(edgeSnap, id, "fromId"), ...touching(edgeSnap, id, "toId")];
  if (conflictingOwnerEdge(s, liveEdges, id, owner))
    throw new Error(`Legacy entity ${id} is already linked to another ${keyEdge.target}`);
  const eid = await edgeId(keyEdge.relationType, ...ownerPair(keyEdge, id, owner));
  if (cur["reconciledOwnerId"] === owner && edgeSnap.edges.get(eid)?.active) {
    return { outcome: "committed", value: { entity: cur, unchanged: true } };
  }
  const meta = { updatedAt: rt.now(), updatedBy: operationActor(c) };
  const evidence = i["ownerEvidence"] === undefined ? null : S.parseEvidence(i["ownerEvidence"]);
  const entity = { ...cur, ...meta, version: expectedVersion + 1, reconciledOwnerId: owner };
  const edge = { ...keyRelationAtId(keyEdge, id, owner, eid, meta), evidence };
  return G.apply(
    rt.graph,
    a,
    requestId,
    [
      { kind: "node", value: entity },
      { kind: "edge", value: edge },
    ],
    {
      entity,
    },
  );
}
function endpointLabel(node: G.Node): string | undefined {
  const title = ["commitSubject", "title", "name", "label", "path"]
    .map((k) => node[k])
    .find(
      (v): v is string =>
        typeof v === "string" && v.trim().length > 0 && v.trim() !== node.id && v.trim() !== node.hash,
    );
  const code = ["shortId", "identifier"]
    .map((k) => node[k])
    .find((v): v is string => typeof v === "string" && v.trim().length > 0);
  if (title) {
    const clean = title.trim();
    const cleanCode = code?.trim();
    return cleanCode && cleanCode !== clean ? `${clean} (${cleanCode})` : clean;
  }
  return code?.trim() ?? (typeof node.hash === "string" ? node.hash.slice(0, 12) : undefined);
}
function enrichEdge(edge: G.Edge, nodes: ReadonlyMap<string, G.Node>, side: "toId" | "fromId"): G.Edge {
  const target = nodes.get(edge[side]);
  if (!target) return edge;
  const hasLabel = typeof edge.label === "string" && edge.label.trim().length > 0;
  const label = hasLabel ? undefined : endpointLabel(target);
  const shortId = ["shortId", "identifier"]
    .map((k) => target[k])
    .find((v): v is string => typeof v === "string" && v.trim().length > 0)
    ?.trim();
  return {
    ...edge,
    targetType: target.entityType,
    ...(label ? { label } : {}),
    ...(shortId ? { shortId } : {}),
  };
}
export async function describeRelationEndpoints(
  graph: G.Runtime["graph"],
  scope: G.Access["scope"],
  signal: AbortSignal,
  outgoing: readonly G.Edge[],
  incoming: readonly G.Edge[],
  allowedTypes?: readonly string[],
  knownNodes?: ReadonlyMap<string, G.Node>,
) {
  const uniqueIds = [...new Set([...outgoing.map((edge) => edge.toId), ...incoming.map((edge) => edge.fromId)])];
  const missingIds = knownNodes ? uniqueIds.filter((id) => !knownNodes.has(id)) : uniqueIds;
  const fetched = missingIds.length
    ? (
        await G.readByIds(
          graph,
          scope,
          missingIds.map((id) => `node:${id}`),
          signal,
        )
      ).nodes
    : new Map<string, G.Node>();
  const nodes = new Map<string, G.Node>();
  if (knownNodes) {
    for (const [id, node] of knownNodes) nodes.set(id, node);
  }
  for (const [id, node] of fetched) nodes.set(id, node);

  const readable =
    allowedTypes && !allowedTypes.includes("*")
      ? new Map([...nodes].filter(([, node]) => allowedTypes.includes(node.entityType)))
      : nodes;
  return {
    outgoing: outgoing.map((edge) => enrichEdge(edge, readable, "toId")),
    incoming: incoming.map((edge) => enrichEdge(edge, readable, "fromId")),
    nodes,
  };
}
function findMissingDependencies(
  s: S.EntitySchema,
  outgoing: readonly G.Edge[],
  incoming: readonly G.Edge[],
  nodes: ReadonlyMap<string, G.Node>,
): string[] {
  const checks = S.describeDependencies(s)
    .dependencies.filter((dep) => !dep.requiredForFillOnly)
    .map((dep) => {
      const inverse = s.keyEdge?.relationType === dep.relationType && s.keyEdge.side === "to";
      const ids = (inverse ? incoming : outgoing)
        .filter((edge) => edge.relationType === dep.relationType)
        .map((edge) => (inverse ? edge.fromId : edge.toId));
      return { dep, ids, count: s.relations.required?.[dep.relationType]?.count ?? 1 };
    });
  return checks
    .filter(
      ({ dep, ids, count }) =>
        new Set(
          ids.filter((id) => {
            const target = nodes.get(id);
            return target && dep.targets.includes(target.entityType);
          }),
        ).size < count,
    )
    .map(({ dep }) => dep.relationType);
}
async function get(rt: G.Runtime, s: S.EntitySchema, a: G.Access, c: OperationContext, id: string) {
  const entity = await readNode(rt, a, s, id);
  if (!entity) return null;
  const { snapshot } = await G.load(rt, c, { edgeEndpointId: id });
  const rawOutgoing = touching(snapshot, id, "fromId");
  const rawIncoming = touching(snapshot, id, "toId");
  const { outgoing, incoming, nodes } = await describeRelationEndpoints(
    rt.graph,
    a.scope,
    a.signal,
    rawOutgoing,
    rawIncoming,
    c.principal.types,
    snapshot.nodes,
  );
  const missingDependencies = findMissingDependencies(s, rawOutgoing, rawIncoming, nodes);
  return {
    entity: readView(s, entity),
    outgoing,
    incoming,
    ...(missingDependencies.length ? { missingDependency: missingDependencies[0], missingDependencies } : {}),
  };
}
const top = { idField: "id", inputField: "id", entityField: "entity", titleField: "title" };
function individualColumns(s: S.EntitySchema) {
  return Object.keys(s.fields).filter(
    (name) => name !== s.titleField && name !== s.summaryField && !(s.idPrefix && name === "identifier"),
  );
}
function defaultListColumns(s: S.EntitySchema): readonly string[] {
  const individual = new Set(individualColumns(s));
  const extra = (s.listColumns ?? []).filter((name) => individual.has(name) && !s.fields[name]?.technical);
  return [...(s.idPrefix ? ["shortId"] : []), "title", "summary", ...extra.slice(0, 2), "updatedAt"];
}
function collectionLocales(s: S.EntitySchema) {
  return Object.fromEntries(
    (["en", "ru"] as const).map((lang) => [
      lang,
      {
        ...s.locales?.[lang],
        ...Object.fromEntries(
          Object.entries(entityBaseAttributes).map(([name, labels]) => [`field-${name}`, labels[lang]]),
        ),
      },
    ]),
  );
}
function keyFieldOf(s: S.EntitySchema): { readonly keyField?: string } {
  const [key] = s.key;
  return s.key.length === 1 && key ? { keyField: key } : {};
}
const collectionPresentation = (s: S.EntitySchema) => ({
  space: s.locales?.en?.space ?? "Entities",
  label: s.menu,
  ...(s.idPrefix === undefined ? {} : { idPrefix: s.idPrefix }),
  columns: defaultListColumns(s),
  fieldKeys: [...Object.keys(entityBaseAttributes), ...individualColumns(s)],
  ...(s.labelListFields ? { labelListFields: s.labelListFields } : {}),
  enumFields: Object.keys(s.fields).filter((name) => s.fields[name]?.values !== undefined),
  ...keyFieldOf(s),
  titleField: s.titleField,
  ...(s.summaryField === undefined ? {} : { summaryField: s.summaryField }),
  locales: collectionLocales(s),
});
const collection = (s: S.EntitySchema) => ({
  ...collectionPresentation(s),
  schemaOperation: `${s.prefix}.schema`,
  ...(s.keyEdge && !s.keyEdge.optional ? { requiredOwner: s.keyEdge.target } : {}),
  detail: { ...top, operation: `${s.prefix}.get`, outgoingField: "outgoing", incomingField: "incoming" },
});
type Queries = Readonly<Record<string, EntityQuery>>;
type RecordAction = "get" | "create" | "upsert" | "update" | "delete";
export type EntityOperationSpec = OperationSpec & { readonly recordAction?: RecordAction };
const recordOp = (
  rt: G.Runtime,
  s: Owner,
  action: RecordAction,
  inputSchema: OperationSpec["inputSchema"],
  fn: Direct,
): EntityOperationSpec => ({
  ...op(rt, s, action, action === "get" ? "read" : "write", inputSchema, fn),
  recordAction: action,
});
function relationWriteOp(
  rt: G.Runtime,
  s: S.EntitySchema,
  relations: ReturnType<typeof relationInputs>,
  on: boolean,
): EntityOperationSpec {
  const action = on ? "relation.link" : "relation.unlink";
  return {
    ...op(rt, s, action, "write", on ? relations.link : relations.unlink, (i, _a, c) =>
      relationOpHandler(rt, s, on)(i, c),
    ),
    universalWrite: action,
  };
}

function baseOperations(rt: G.Runtime, s: S.EntitySchema, deletable?: true, batching = true): EntityOperationSpec[] {
  const inputs = entityInputs(s);
  const relations = relationInputs(s);
  const entitySchema = () => S.schemaView(s);
  return [
    {
      ...op(rt, s, "schema", "read", inputs.schema, () => Promise.resolve(entitySchema())),
      description: `Describe fields accepted when creating ${s.prefix} records`,
      entitySchema: () => ({ ...entitySchema(), collection: collection(s) }),
    },
    op(rt, s, "resolve", "read", inputs.resolve, (i, a) => resolve(rt, s, i, a)),
    recordOp(rt, s, "get", inputs.get, (i, a, c) => get(rt, s, a, c, S.string(i["id"]))),
    {
      ...op(rt, s, "list", "read", inputs.list, (i, a, c) => listPaged(rt, s, i, a, c)),
      collection: collection(s),
    },
    full(rt, s, "search", inputs.search, (i, sn) => list(sn, s, i, S.string(i["query"])), s.prefix),
    recordOp(rt, s, "create", inputs.create, writeHandler(rt, s, false)),
    recordOp(rt, s, "upsert", inputs.upsert, writeHandler(rt, s, true)),
    recordOp(rt, s, "update", inputs.update, (i, a, c) => update(rt, s, i, a, c)),
    {
      ...op(rt, s, "confirm", "write", entityDeleteInput, (i, a, c) => confirm(rt, s, i, a, c)),
      universalWrite: "confirm",
    },
    ...(s.legacyUnscopedId && s.keyEdge
      ? [op(rt, s, "reconcile", "write", entityReconcileInput, (i, a, c) => reconcileOwner(rt, s, i, a, c))]
      : []),
    ...(deletable ? [createDeleteOp(rt, s)] : []),
    relationWriteOp(rt, s, relations, true),
    relationWriteOp(rt, s, relations, false),
    ...(batching ? batchOperations(rt, s, inputs, relations) : []),
  ];
}

function batchOperations(
  rt: G.Runtime,
  s: S.EntitySchema,
  inputs: ReturnType<typeof entityInputs>,
  relations: ReturnType<typeof relationInputs>,
) {
  return [
    ...(!s.legacyKey ? [op(rt, s, "upsert-batch", "write", inputs.upsertBatch, writeBatch(rt, s))] : []),
    op(rt, s, "relation.link-batch", "write", relations.linkBatch, (i, _a, c) => relationBatch(rt, s)(i, c)),
  ];
}

const defaultUniversalWrites = ["create", "update", "relation.link", "relation.unlink", "confirm"] as const;
export function operationsFor(
  rt: G.Runtime,
  s: S.EntitySchema,
  qs: Queries,
  deletable?: true,
  batching = true,
  universalWrites: readonly EntityWriteAction[] = defaultUniversalWrites,
) {
  const builtins = baseOperations(rt, s, deletable, batching).map(({ universalWrite, ...operation }) => {
    const { recordAction } = operation;
    const action = recordAction === "create" || recordAction === "update" ? recordAction : universalWrite;
    return Object.freeze({
      ...operation,
      internalToWorkspace: true as const,
      ...(action && universalWrites.includes(action) ? { universalWrite: action } : {}),
    });
  });
  return [
    ...builtins,
    ...Object.entries(qs).map(([n, q]) =>
      Object.freeze(full(rt, s, n, entityReadInput, (i, sn) => q(sn, S.string(i["id"])))),
    ),
  ];
}
