import { graph, type Graph, type Scope } from "@madarch/contract-graph";
import type { OperationContext, OperationDescriptor, OperationSpec } from "@madarch/contract-operations";
import type { PluginContext } from "@madarch/plugin-api";
import { readSnapshot, type Edge, type Node } from "@madarch/entity-runtime";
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

type AuthorizedStatement = {
  readonly entity: Data;
  readonly grounds: readonly Data[];
};

function groundingEdges(raw: unknown): Data[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (edge: unknown): edge is Data =>
      typeof edge === "object" &&
      edge !== null &&
      "active" in edge &&
      "relationType" in edge &&
      edge.active === true &&
      edge.relationType === "grounded-in",
  );
}

async function fetchAuthorizedStatements(
  stmtIds: readonly string[],
  reads: readonly OperationDescriptor[],
  context: OperationContext,
  signal: AbortSignal,
): Promise<ReadonlyMap<string, AuthorizedStatement>> {
  if (!stmtIds.length) return new Map();
  const binding = resolveEntityDescriptors(reads, "doc.statement");
  if (!binding || !context.invoke) throw new Error("Statement read forbidden");
  const uniq = [...new Set(stmtIds)];
  const results = await Promise.all(
    uniq.map(async (id) => {
      const raw = await context.invoke?.(binding.detail.operation, { [binding.detail.inputField]: id }, signal);
      const entity = unwrapDetailEntity(raw, binding.detail);
      const outgoing = raw && typeof raw === "object" && "outgoing" in raw ? raw.outgoing : undefined;
      return [id, entity, groundingEdges(outgoing)] as const;
    }),
  );
  const map = new Map<string, AuthorizedStatement>();
  for (const [id, entity, grounds] of results) {
    if (entity && entity[binding.detail.idField] === id) map.set(id, { entity, grounds });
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

const trimStr = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

function blockEmbedItem(block: Node): BlockBodyItem | undefined {
  const [sk, si] = [trimStr(block["embedSourceKind"]), trimStr(block["embedSourceId"])];
  if (!sk || !si) return undefined;
  const [vk, vi] = [trimStr(block["embedViewKind"]), trimStr(block["embedViewId"])];
  const view = vk && vi ? { entityKind: vk, id: vi } : undefined;
  return { kind: "embed", id: block.id, ref: { source: { entityKind: sk, id: si }, ...(view ? { view } : {}) } };
}

const blockSummary = (block: Node) => ({
  id: block.id,
  title: typeof block["title"] === "string" ? block["title"] : "",
  name: typeof block["name"] === "string" ? block["name"] : "",
});

function formatBlocks(
  ordered: readonly Node[],
  edgeLists: readonly (readonly Edge[])[],
  stmtMap: ReadonlyMap<string, AuthorizedStatement>,
) {
  const items: BlockBodyItem[] = [];
  const blocks: ReturnType<typeof blockSummary>[] = [];
  const statements: { blockId: string; statement: Data; grounds: readonly Data[] }[] = [];
  for (let i = 0; i < ordered.length; i += 1) {
    const block = ordered[i];
    if (!block) continue;
    blocks.push(blockSummary(block));
    const authorized = (edgeLists[i] ?? []).flatMap((edge) => {
      const statement = stmtMap.get(edge.toId);
      return statement ? [statement] : [];
    });
    for (const { entity, grounds } of authorized) statements.push({ blockId: block.id, statement: entity, grounds });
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
  if (!blockEdges.length) return { items: [], blocks: [], statements: [] };
  const blockNodes = await readNodesByIds(
    backend,
    scope,
    blockEdges.map((e) => e.toId),
    signal,
  );
  const ordered = blockEdges.map((e) => blockNodes.get(e.toId)).filter((n): n is Node => n?.entityType === "block");
  const edgeLists = await Promise.all(
    ordered.map(async (b) => {
      const snap = await readSnapshot(backend, scope, signal, 50, { edgeEndpointId: b.id, limit: 200 });
      return orderedTargets(snap.edges.values(), b.id, "has-statement");
    }),
  );
  const stmtIds = edgeLists.flatMap((list) => list.map((e) => e.toId));
  return formatBlocks(ordered, edgeLists, await fetchAuthorizedStatements(stmtIds, reads, context, signal));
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
      const owner = parseOwnerInput(raw);
      await verifyOwnerAccess(owner, reads, context, signal);
      return loadOrderedBlocks(backend, resolveScope(context), owner.id, reads, context, signal);
    },
  };
}
