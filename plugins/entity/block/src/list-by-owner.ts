import { graph, type Graph, type Scope } from "@madarch/contract-graph";
import {
  readOperationErrorCode,
  type OperationContext,
  type OperationDescriptor,
  type OperationSpec,
} from "@madarch/contract-operations";
import type { PluginContext } from "@madarch/plugin-api";
import { isEntityPublished, readSnapshot, type Edge, type Node } from "@madarch/entity-runtime";
import {
  parseOwnerInput,
  resolveEntityDescriptors,
  unwrapDetailEntity,
  verifyOwnerAccess,
  type Data,
} from "./list-owner-access.ts";
import { ownerListInput } from "./list-by-owner.operation-schemas.ts";
import { schema } from "./schema.ts";

type ResolveScope = (c: OperationContext) => Scope;

function compareEdges(a: Edge, b: Edge): number {
  const posA = typeof a["position"] === "string" ? a["position"] : "";
  const posB = typeof b["position"] === "string" ? b["position"] : "";
  if (posA !== posB) return posA < posB ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function orderedTargets(edges: Iterable<Edge>, fromId: string, relationType: string): Edge[] {
  return [...edges]
    .filter((e) => e.active && e.fromId === fromId && e.relationType === relationType)
    .sort(compareEdges);
}

function statementText(s: Data): string {
  return typeof s["text"] === "string" ? s["text"] : typeof s["statement"] === "string" ? s["statement"] : "";
}

function blockValue(block: Node, statements: readonly Data[]): string {
  if (statements.length > 0) return statements.map(statementText).filter(Boolean).join("\n\n");
  return typeof block["title"] === "string" ? block["title"] : typeof block["name"] === "string" ? block["name"] : "";
}

async function readNodesByIds(backend: Graph, scope: Scope, ids: readonly string[], signal: AbortSignal) {
  const nodes = new Map<string, Node>();
  const uniq = [...new Set(ids)];
  for (let i = 0; i < uniq.length; i += 200) {
    const chunk = uniq.slice(i, i + 200).map((id) => `node:${id}`);
    const snap = await readSnapshot(backend, scope, signal, 50, { ids: chunk });
    for (const [id, node] of snap.nodes) nodes.set(id, node);
  }
  return nodes;
}

type InlineRefEntry = { readonly targetId: string; readonly surface: string; readonly occurrence?: number };

function inlineRefStrings(item: object) {
  const id = "targetId" in item ? item.targetId : undefined;
  const text = "surface" in item ? item.surface : undefined;
  return { targetId: typeof id === "string" ? id.trim() : "", surface: typeof text === "string" ? text.trim() : "" };
}

function toInlineRef(item: object): InlineRefEntry | undefined {
  const { targetId, surface } = inlineRefStrings(item);
  if (!targetId || !surface) return undefined;
  const occurrence = "occurrence" in item ? item.occurrence : undefined;
  if (occurrence === undefined) return { targetId, surface };
  if (typeof occurrence === "number" && Number.isSafeInteger(occurrence) && occurrence >= 0) {
    return { targetId, surface, occurrence };
  }
  return undefined;
}

export function parseInlineRefs(raw: string): InlineRefEntry[] {
  if (!raw.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const entries = parsed.filter(
      (item): item is object => typeof item === "object" && item !== null && !Array.isArray(item),
    );
    return entries.flatMap((item) => {
      const ref = toInlineRef(item);
      return ref ? [ref] : [];
    });
  } catch {
    return [];
  }
}

type ActiveStatementEdge = { readonly active: true; readonly relationType: string };

type AuthorizedStatement = {
  readonly entity: Data;
  readonly grounds: readonly ActiveStatementEdge[];
  readonly aboutIds: readonly string[];
  readonly inlineRefs: readonly InlineRefEntry[];
};

function activeStatementEdges(detail: object | undefined): ActiveStatementEdge[] {
  if (!detail || !("outgoing" in detail) || !Array.isArray(detail.outgoing)) return [];
  const edges = detail.outgoing.filter((edge): edge is object => typeof edge === "object" && edge !== null);
  return edges.filter(
    (edge): edge is ActiveStatementEdge =>
      "active" in edge && edge.active === true && "relationType" in edge && typeof edge.relationType === "string",
  );
}

function statementLinks(detail: object | undefined): Pick<AuthorizedStatement, "grounds" | "aboutIds"> {
  const edges = activeStatementEdges(detail);
  const grounds = edges.filter((edge) => edge.relationType === "grounded-in");
  const aboutIds = edges.flatMap((edge) =>
    edge.relationType === "about" && "toId" in edge && typeof edge.toId === "string" ? [edge.toId] : [],
  );
  return { grounds, aboutIds };
}

type FragmentReference = {
  readonly ref: { readonly entityKind: string; readonly id: string };
  readonly entityType?: string;
  readonly entityLabel?: string;
  readonly label: string;
  readonly surface?: string;
  readonly occurrence?: number;
  readonly description?: string;
  readonly role: boolean;
};

async function fetchReferences(
  nodes: ReadonlyMap<string, Node>,
  reads: readonly OperationDescriptor[],
  context: OperationContext,
  signal: AbortSignal,
): Promise<ReadonlyMap<string, FragmentReference>> {
  const result = new Map<string, FragmentReference>();
  if (!context.invoke) return result;
  const kinds = new Map(reads.map((op) => [op.entityType, op.entityKind]));
  const targets = [...nodes.values()];
  const batchSize = 16;
  for (let offset = 0; offset < targets.length; offset += batchSize) {
    signal.throwIfAborted();
    const batch = targets.slice(offset, offset + batchSize);
    const references = await Promise.all(
      batch.map((node) => {
        const kind = kinds.get(node.entityType);
        return kind ? readReference(node.id, kind, reads, context, signal) : Promise.resolve(undefined);
      }),
    );
    for (const reference of references) {
      if (reference) result.set(reference.ref.id, reference);
    }
  }
  return result;
}

const publicationSchemaFor = (reads: readonly OperationDescriptor[], kind: string, entity: Data) => {
  if (entity["entityType"] === "adr") {
    return {
      fields: { status: { type: "value-set-value" } },
      grounding: { blocks: [], publication: { field: "status", values: ["accepted"] } },
    };
  }
  const op = reads.find((item) => item.entityKind === kind && item.collection);
  const hasStatus = Boolean(op?.collection?.fieldKeys?.includes("status"));
  return { fields: hasStatus ? { status: { type: "value-set-value" } } : {} };
};

const readCollectionMeta = (reads: readonly OperationDescriptor[], kind: string) => {
  const op = reads.find((item) => item.entityKind === kind && item.collection);
  return { type: op?.entityType, label: op?.collection?.label };
};

const isMaskedReadError = (error: object): boolean =>
  readOperationErrorCode(error) === "access_denied" ||
  (error instanceof Error && error.message === "Operation not found");

async function settleReferenceRead(pending: ReturnType<NonNullable<OperationContext["invoke"]>>, signal: AbortSignal) {
  try {
    const response = await pending;
    return response && typeof response === "object" ? response : undefined;
  } catch (error) {
    signal.throwIfAborted();
    if (error !== null && typeof error === "object" && isMaskedReadError(error)) return undefined;
    throw error;
  }
}

async function readReference(
  id: string,
  kind: string,
  reads: readonly OperationDescriptor[],
  context: OperationContext,
  signal: AbortSignal,
) {
  const { invoke } = context;
  const detail = resolveEntityDescriptors(reads, kind, context)?.detail;
  if (!detail || !invoke) return undefined;
  const raw = await settleReferenceRead(invoke(detail.operation, { [detail.inputField]: id }, signal), signal);
  const entity = unwrapDetailEntity(raw, detail);
  if (entity?.[detail.idField] !== id || !isEntityPublished(publicationSchemaFor(reads, kind, entity), entity)) {
    return undefined;
  }
  return referenceFromEntity(entity, detail.titleField ?? "title", kind, id, readCollectionMeta(reads, kind));
}

function referenceFromEntity(
  entity: Data,
  titleField: string,
  kind: string,
  id: string,
  meta: ReturnType<typeof readCollectionMeta>,
) {
  const label = entity[titleField];
  if (typeof label !== "string" || !label.trim()) return undefined;
  const summary = entity["summary"];
  const description = typeof summary === "string" && summary.trim() ? summary : undefined;
  return referenceView(kind, id, label, description, meta.type, meta.label);
}

function referenceView(
  entityKind: string,
  id: string,
  label: string,
  description: string | undefined,
  entityType?: string,
  entityLabel?: string,
): FragmentReference {
  return {
    ref: { entityKind, id },
    ...(entityType ? { entityType } : {}),
    ...(entityLabel ? { entityLabel } : {}),
    label,
    role: entityKind === "org.role",
    ...(description === undefined ? {} : { description }),
  };
}

async function fetchAuthorizedStatements(
  stmtIds: readonly string[],
  reads: readonly OperationDescriptor[],
  context: OperationContext,
  signal: AbortSignal,
): Promise<ReadonlyMap<string, AuthorizedStatement>> {
  if (!stmtIds.length) return new Map();
  const binding = resolveEntityDescriptors(reads, "doc.statement", context);
  if (!binding || !context.invoke) throw new Error("Statement read forbidden");
  const uniq = [...new Set(stmtIds)];
  const results = await Promise.all(
    uniq.map(async (id) => {
      const raw = await context.invoke?.(binding.detail.operation, { [binding.detail.inputField]: id }, signal);
      const response = raw && typeof raw === "object" ? raw : undefined;
      const entity = unwrapDetailEntity(response, binding.detail);
      const links = statementLinks(response);
      const rawRefs = entity?.["fragmentRefs"];
      const inlineRefs = typeof rawRefs === "string" ? parseInlineRefs(rawRefs) : [];
      return [id, entity, { ...links, inlineRefs }] as const;
    }),
  );
  const map = new Map<string, AuthorizedStatement>();
  for (const [id, entity, links] of results) {
    if (entity && entity[binding.detail.idField] === id) map.set(id, { entity, ...links });
  }
  return map;
}

type BlockBodyItem =
  | { readonly kind: "value"; readonly id: string; readonly format: "plain"; readonly value: string }
  | {
      readonly kind: "embed";
      readonly id: string;
      readonly ref: {
        readonly source: { readonly entityKind: string; readonly id: string };
        readonly view?: { readonly entityKind: string; readonly id: string };
      };
    };

function blockEmbedRef(block: Node, kindField: string, idField: string) {
  const kindValue = block[kindField];
  const idValue = block[idField];
  if (typeof kindValue !== "string" || typeof idValue !== "string") return undefined;
  const entityKind = kindValue.trim();
  const id = idValue.trim();
  return entityKind && id ? { entityKind, id } : undefined;
}

function blockEmbedItem(block: Node): BlockBodyItem | undefined {
  const source = blockEmbedRef(block, "embedSourceKind", "embedSourceId");
  if (!source) return undefined;
  const view = blockEmbedRef(block, "embedViewKind", "embedViewId");
  return { kind: "embed", id: block.id, ref: { source, ...(view ? { view } : {}) } };
}

const blockSummary = (block: Node) => ({
  id: block.id,
  title: typeof block["title"] === "string" ? block["title"] : "",
  name: typeof block["name"] === "string" ? block["name"] : "",
});

const redactStatementFragmentRefs = (
  entity: Data,
  inlineRefs: readonly InlineRefEntry[],
  references: ReadonlyMap<string, FragmentReference>,
): Data => {
  if (!Object.hasOwn(entity, "fragmentRefs") || entity["fragmentRefs"] == null) return entity;
  const safe = inlineRefs.filter((r) => references.has(r.targetId));
  return { ...entity, fragmentRefs: safe.length ? JSON.stringify(safe) : null };
};

type FormattedStatement = {
  blockId: string;
  statement: Data;
  grounds: AuthorizedStatement["grounds"];
  references: FragmentReference[];
};

function formatBlocks(
  ordered: readonly Node[],
  edgeLists: readonly (readonly Edge[])[],
  stmtMap: ReadonlyMap<string, AuthorizedStatement>,
  references: ReadonlyMap<string, FragmentReference>,
) {
  const items: BlockBodyItem[] = [];
  const blocks: ReturnType<typeof blockSummary>[] = [];
  const statements: FormattedStatement[] = [];
  for (let i = 0; i < ordered.length; i += 1) {
    const block = ordered[i];
    if (!block) continue;
    blocks.push(blockSummary(block));
    const authorized = (edgeLists[i] ?? []).flatMap((edge) => {
      const statement = stmtMap.get(edge.toId);
      return statement ? [statement] : [];
    });
    for (const { entity, grounds, aboutIds, inlineRefs } of authorized) {
      statements.push({
        blockId: block.id,
        statement: redactStatementFragmentRefs(entity, inlineRefs, references),
        grounds,
        references: mergeStatementReferences(aboutIds, inlineRefs, references),
      });
    }
    const embed = blockEmbedItem(block);
    if (embed) {
      items.push(embed);
      continue;
    }
    const value = blockValue(
      block,
      authorized.map(({ entity }) => entity),
    );
    if (value) items.push({ kind: "value", id: block.id, format: "plain", value });
  }
  return { items, blocks, statements };
}

function mergeStatementReferences(
  aboutIds: readonly string[],
  inlineRefs: readonly InlineRefEntry[],
  references: ReadonlyMap<string, FragmentReference>,
): FragmentReference[] {
  const out: FragmentReference[] = [];
  const covered = new Set<string>();
  for (const entry of inlineRefs) {
    const ref = references.get(entry.targetId);
    if (!ref) continue;
    covered.add(entry.targetId);
    out.push({
      ...ref,
      surface: entry.surface,
      ...(entry.occurrence !== undefined ? { occurrence: entry.occurrence } : {}),
    });
  }
  for (const id of aboutIds) {
    if (covered.has(id)) continue;
    covered.add(id);
    const ref = references.get(id);
    if (ref) out.push(ref);
  }
  return out;
}

function appendDirectStatements(
  formatted: ReturnType<typeof formatBlocks>,
  directEdges: readonly Edge[],
  statements: ReadonlyMap<string, AuthorizedStatement>,
  references: ReadonlyMap<string, FragmentReference>,
) {
  for (const edge of directEdges) {
    const auth = statements.get(edge.toId);
    if (!auth) continue;
    const links = mergeStatementReferences(auth.aboutIds, auth.inlineRefs, references);
    const field = typeof auth.entity["fragmentField"] === "string" ? auth.entity["fragmentField"] : "";
    formatted.statements.push({
      blockId: field,
      statement: redactStatementFragmentRefs(auth.entity, auth.inlineRefs, references),
      grounds: auth.grounds,
      references: links,
    });
  }
  return formatted;
}

const collectStatementTargetIds = (statements: ReadonlyMap<string, AuthorizedStatement>): string[] =>
  [...statements.values()].flatMap(({ aboutIds, inlineRefs }) => [...aboutIds, ...inlineRefs.map((r) => r.targetId)]);

async function loadBlockNodesAndEdges(backend: Graph, scope: Scope, blockEdges: readonly Edge[], signal: AbortSignal) {
  const blockNodes = blockEdges.length
    ? await readNodesByIds(
        backend,
        scope,
        blockEdges.map((e) => e.toId),
        signal,
      )
    : new Map<string, Node>();
  const ordered = blockEdges.map((e) => blockNodes.get(e.toId)).filter((n): n is Node => n?.entityType === "block");
  const edgeLists = await Promise.all(
    ordered.map(async (b) => {
      const snap = await readSnapshot(backend, scope, signal, 50, { edgeEndpointId: b.id, limit: 200 });
      return orderedTargets(snap.edges.values(), b.id, "has-statement");
    }),
  );
  return { ordered, edgeLists };
}

async function loadOrderedBlocks(
  backend: Graph,
  scope: Scope,
  ownerId: string,
  reads: readonly OperationDescriptor[],
  context: OperationContext,
  signal: AbortSignal,
) {
  const ownerSnap = await readSnapshot(backend, scope, signal, 50, { edgeEndpointId: ownerId, limit: 200 });
  const blockEdges = orderedTargets(ownerSnap.edges.values(), ownerId, "has-block");
  const directEdges = orderedTargets(ownerSnap.edges.values(), ownerId, "has-statement");
  if (!blockEdges.length && !directEdges.length) return { items: [], blocks: [], statements: [] };
  const { ordered, edgeLists } = await loadBlockNodesAndEdges(backend, scope, blockEdges, signal);
  const stmtIds = [...edgeLists.flatMap((list) => list.map((e) => e.toId)), ...directEdges.map((e) => e.toId)];
  const statements = await fetchAuthorizedStatements(stmtIds, reads, context, signal);
  const nodes = await readNodesByIds(backend, scope, collectStatementTargetIds(statements), signal);
  const references = await fetchReferences(nodes, reads, context, signal);
  return appendDirectStatements(
    formatBlocks(ordered, edgeLists, statements, references),
    directEdges,
    statements,
    references,
  );
}

export function createBlockListByOwnerOp(ctx: PluginContext, resolveScope: ResolveScope): OperationSpec {
  return {
    name: "block.list-by-owner",
    description: "List ordered body blocks for an owner object",
    locales: { en: { title: "List blocks by owner" }, ru: { title: "Список блоков объекта" } },
    permission: "block.read",
    entityKind: schema.kind,
    mode: "read",
    scope: "workspace",
    objectRole: "blocks",
    inputSchema: ownerListInput,
    async handler(raw, context) {
      const backend = ctx.get(graph);
      if (!backend) throw new Error("Missing graph");
      const signal = AbortSignal.any([ctx.signal, context.signal]);
      signal.throwIfAborted();
      const reads = context.describeWorkspaceReads?.();
      if (!reads) throw new Error("Owner unavailable");
      const owner = parseOwnerInput(raw && typeof raw === "object" ? raw : undefined);
      await verifyOwnerAccess(owner, reads, context, signal);
      return loadOrderedBlocks(backend, resolveScope(context), owner.id, reads, context, signal);
    },
  };
}
