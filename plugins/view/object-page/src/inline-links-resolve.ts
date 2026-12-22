import { hashHref, record, type UiComponentContext } from "@madarch/contract-ui";

export interface InlineLink {
  readonly href: string;
  readonly title: string;
}

type Row = Readonly<Record<string, unknown>>;
type Op = UiComponentContext["operations"][number];

const READ_PAGE_LIMIT = 1000;
const MAX_READ_PAGES = 10;

function unwrapNode(raw: unknown): Row | undefined {
  const row = record(raw);
  const fact = record(row?.fact) ?? row;
  if (fact?.kind !== "node") return undefined;
  const value = record(fact.value);
  return value && typeof value.id === "string" ? value : undefined;
}

function foldLatestNodes(items: readonly unknown[], into: Map<string, Row>): void {
  for (const raw of items) {
    const node = unwrapNode(raw);
    if (!node) continue;
    const id = node.id as string;
    const prev = into.get(id);
    if (prev && Number(node.version ?? 0) < Number(prev.version ?? 0)) continue;
    into.set(id, node);
  }
}

async function readPage(context: UiComponentContext, cursor: string | undefined, signal: AbortSignal) {
  const input = cursor ? { limit: READ_PAGE_LIMIT, cursor } : { limit: READ_PAGE_LIMIT };
  const res = record(await context.invoke("graph.read", input, signal).catch(() => null));
  if (!res || !Array.isArray(res.items)) return undefined;
  const next = typeof res.cursor === "string" && res.cursor ? res.cursor : undefined;
  return { items: res.items as readonly unknown[], next };
}

async function readCompleteNodes(context: UiComponentContext, signal: AbortSignal) {
  const nodes = new Map<string, Row>();
  if (!context.operations.some((op) => op.name === "graph.read")) return { nodes, complete: false };
  let cursor: string | undefined;
  for (let page = 0; page < MAX_READ_PAGES; page++) {
    const res = await readPage(context, cursor, signal);
    if (!res) return { nodes, complete: false };
    foldLatestNodes(res.items, nodes);
    if (!res.next) return { nodes, complete: true };
    cursor = res.next;
  }
  return { nodes, complete: false };
}

function collectionOpsByType(operations: UiComponentContext["operations"]): Map<string, Op> {
  const map = new Map<string, Op>();
  for (const op of operations) {
    if (!op.collection) continue;
    if (op.owner && !map.has(op.owner)) map.set(op.owner, op);
    const prefix = op.name.endsWith(".list") ? op.name.slice(0, -5) : "";
    if (prefix && !map.has(prefix)) map.set(prefix, op);
  }
  return map;
}

const nodeType = (node: Row): string => (typeof node.entityType === "string" ? node.entityType : "");

function candidateTypes(nodes: ReadonlyMap<string, Row>, tokenSet: ReadonlySet<string>): Set<string> {
  const types = new Set<string>();
  for (const node of nodes.values()) {
    const type = nodeType(node);
    if (!type || types.has(type)) continue;
    if (Object.values(node).some((v) => typeof v === "string" && tokenSet.has(v))) types.add(type);
  }
  return types;
}

async function readSingleKey(
  context: UiComponentContext,
  schemaOp: string,
  signal: AbortSignal,
): Promise<string | undefined> {
  const schema = record(await context.invoke(schemaOp, {}, signal).catch(() => null));
  const key = Array.isArray(schema?.key) ? (schema.key as readonly unknown[]) : [];
  return key.length === 1 && typeof key[0] === "string" && key[0] ? key[0] : undefined;
}

async function loadDeclaredKeyFields(
  context: UiComponentContext,
  types: ReadonlySet<string>,
  opsByType: ReadonlyMap<string, Op>,
  signal: AbortSignal,
): Promise<Map<string, string>> {
  const keyFields = new Map<string, string>();
  const allowed = new Set(context.operations.map((op) => op.name));
  const tasks = [...types].flatMap((type) => {
    const schemaOp = opsByType.get(type)?.collection?.schemaOperation;
    return schemaOp && allowed.has(schemaOp) ? [[type, schemaOp] as const] : [];
  });
  await Promise.all(
    tasks.map(async ([type, schemaOp]) => {
      const field = await readSingleKey(context, schemaOp, signal);
      if (field) keyFields.set(type, field);
    }),
  );
  return keyFields;
}

function nodeUniqueValues(node: Row, op: Op | undefined, declaredKey: string | undefined): Set<string> {
  const idField = op?.collection?.detail?.idField ?? "id";
  const fields = [idField, "id", "key", declaredKey].map((k) => (k ? node[k] : undefined));
  return new Set(fields.filter((v): v is string => typeof v === "string" && v.length > 0));
}

function indexUniqueMatches(
  nodes: ReadonlyMap<string, Row>,
  tokenSet: ReadonlySet<string>,
  opsByType: ReadonlyMap<string, Op>,
  keyFields: ReadonlyMap<string, string>,
): Map<string, Set<string>> {
  const matches = new Map<string, Set<string>>();
  for (const [id, node] of nodes) {
    const type = nodeType(node);
    for (const value of nodeUniqueValues(node, opsByType.get(type), keyFields.get(type))) {
      if (tokenSet.has(value)) (matches.get(value) ?? matches.set(value, new Set()).get(value))?.add(id);
    }
  }
  return matches;
}

function buildLink(node: Row, id: string, op: Op): InlineLink {
  const titleField = op.collection?.titleField ?? op.collection?.detail?.titleField;
  const rawTitle = titleField ? node[titleField] : undefined;
  const title = typeof rawTitle === "string" && rawTitle.trim() ? rawTitle.trim() : id;
  return { href: hashHref("collection", op.name, id), title };
}

function pickUniqueLink(
  ids: ReadonlySet<string> | undefined,
  currentId: string,
  nodes: ReadonlyMap<string, Row>,
  opsByType: ReadonlyMap<string, Op>,
): InlineLink | undefined {
  if (!ids || ids.size !== 1) return undefined;
  const targetId = [...ids][0];
  if (!targetId || targetId === currentId) return undefined;
  const node = nodes.get(targetId);
  const op = node ? opsByType.get(nodeType(node)) : undefined;
  return node && op ? buildLink(node, targetId, op) : undefined;
}

export async function resolveTokens(
  context: UiComponentContext,
  tokens: readonly string[],
  currentId: string,
  signal: AbortSignal,
): Promise<Map<string, InlineLink>> {
  const result = new Map<string, InlineLink>();
  if (!tokens.length) return result;
  const { nodes, complete } = await readCompleteNodes(context, signal);
  if (!complete) return result;
  const tokenSet = new Set(tokens);
  const opsByType = collectionOpsByType(context.operations);
  const keyFields = await loadDeclaredKeyFields(context, candidateTypes(nodes, tokenSet), opsByType, signal);
  const matches = indexUniqueMatches(nodes, tokenSet, opsByType, keyFields);
  for (const token of tokenSet) {
    const link = pickUniqueLink(matches.get(token), currentId, nodes, opsByType);
    if (link) result.set(token, link);
  }
  return result;
}
