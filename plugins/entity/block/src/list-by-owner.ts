import { graph, type Graph, type Scope } from "@madarch/contract-graph";
import type { OperationContext, OperationDescriptor, OperationSpec } from "@madarch/contract-operations";
import type { PluginContext } from "@madarch/plugin-api";
import { readSnapshot, type Edge, type Node } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

type Data = Readonly<Record<string, unknown>>;
type ResolveScope = (c: OperationContext) => Scope;
interface OwnerInput {
  readonly entityKind: string;
  readonly id: string;
}

const isRecord = (v: unknown): v is Data => typeof v === "object" && v !== null && !Array.isArray(v);
const nonEmpty = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v : undefined);

function parseOwnerInput(raw: unknown): OwnerInput {
  if (!isRecord(raw) || Object.keys(raw).some((k) => k !== "owner")) throw new Error("Expected { owner }");
  const owner = raw["owner"];
  if (!isRecord(owner) || Object.keys(owner).some((k) => k !== "entityKind" && k !== "id")) {
    throw new Error("Invalid owner ref");
  }
  const [entityKind, id] = [nonEmpty(owner["entityKind"]), nonEmpty(owner["id"])];
  if (!entityKind || !id) throw new Error("Invalid owner ref");
  return { entityKind, id };
}

function compareEdges(a: Edge, b: Edge): number {
  const posA = typeof a["position"] === "string" ? a["position"] : "";
  const posB = typeof b["position"] === "string" ? b["position"] : "";
  if (posA !== posB) return posA < posB ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function resolveOwnerDescriptors(reads: readonly OperationDescriptor[], entityKind: string) {
  const candidates = reads.filter((d) => d.entityKind === entityKind && d.collection?.detail !== undefined);
  const first = candidates[0];
  if (!first?.collection?.detail || candidates.some((c) => c.owner !== first.owner)) return undefined;
  const schemaOp = first.collection.schemaOperation ?? `${first.name.replace(/\.list$/, "")}.schema`;
  const detailOp = first.collection.detail.operation;
  const hasSchema = reads.some((d) => d.name === schemaOp && d.owner === first.owner);
  const hasDetail = reads.some((d) => d.name === detailOp && d.owner === first.owner);
  return hasSchema && hasDetail ? { schemaOp, detail: first.collection.detail } : undefined;
}

function schemaAcceptsBlocks(schemaRes: unknown, entityKind: string): boolean {
  if (!isRecord(schemaRes) || schemaRes["kind"] !== entityKind || typeof schemaRes["entityType"] !== "string") {
    return false;
  }
  const pres = isRecord(schemaRes["presentation"]) ? schemaRes["presentation"] : undefined;
  return pres?.["acceptsBlocks"] === true;
}

async function verifyOwnerAccess(owner: OwnerInput, context: OperationContext, signal: AbortSignal): Promise<void> {
  const reads = context.describeWorkspaceReads?.();
  if (!reads || !context.invoke) throw new Error("Owner unavailable");
  const binding = resolveOwnerDescriptors(reads, owner.entityKind);
  if (!binding) throw new Error("Owner unavailable");
  const schemaRes = await context.invoke(binding.schemaOp, {}, signal);
  if (!schemaAcceptsBlocks(schemaRes, owner.entityKind)) throw new Error("Owner does not accept blocks");
  await context.invoke(binding.detail.operation, { [binding.detail.inputField]: owner.id }, signal);
}

function orderedTargets(edges: Iterable<Edge>, fromId: string, relationType: string): Edge[] {
  return [...edges]
    .filter((e) => e.active && e.fromId === fromId && e.relationType === relationType)
    .sort(compareEdges);
}

function statementText(s: Node): string {
  if (typeof s["text"] === "string") return s["text"];
  return typeof s["statement"] === "string" ? s["statement"] : "";
}

function blockValue(block: Node, statements: readonly Node[]): string {
  if (statements.length > 0) return statements.map(statementText).filter(Boolean).join("\n\n");
  if (typeof block["title"] === "string") return block["title"];
  return typeof block["name"] === "string" ? block["name"] : "";
}

async function loadBlockStatements(
  backend: Graph,
  scope: Scope,
  blockId: string,
  signal: AbortSignal,
): Promise<Node[]> {
  const stmtSnap = await readSnapshot(backend, scope, signal, 50, { edgeEndpointId: blockId, limit: 200 });
  const stmtEdges = orderedTargets(stmtSnap.edges.values(), blockId, "has-statement");
  if (!stmtEdges.length) return [];
  const stmtNodesSnap = await readSnapshot(backend, scope, signal, 50, { nodeType: "statement", limit: 200 });
  return stmtEdges
    .map((e) => stmtNodesSnap.nodes.get(e.toId))
    .filter((n): n is Node => n !== undefined && n.entityType === "statement");
}

async function readOrderedBlocks(backend: Graph, scope: Scope, ownerId: string, signal: AbortSignal) {
  const ownerSnap = await readSnapshot(backend, scope, signal, 50, { edgeEndpointId: ownerId, limit: 200 });
  const blockEdges = orderedTargets(ownerSnap.edges.values(), ownerId, "has-block");
  if (!blockEdges.length) return { items: [], blocks: [] };
  const blocksSnap = await readSnapshot(backend, scope, signal, 50, { nodeType: "block", limit: 200 });
  const items: { readonly kind: "value"; readonly id: string; readonly format: "plain"; readonly value: string }[] = [];
  const blocks: { readonly id: string; readonly title: string; readonly name: string }[] = [];
  for (const edge of blockEdges) {
    const block = blocksSnap.nodes.get(edge.toId);
    if (!block || block.entityType !== "block") continue;
    const value = blockValue(block, await loadBlockStatements(backend, scope, block.id, signal));
    blocks.push({
      id: block.id,
      title: typeof block["title"] === "string" ? block["title"] : "",
      name: typeof block["name"] === "string" ? block["name"] : "",
    });
    if (value) items.push({ kind: "value", id: block.id, format: "plain", value });
  }
  return { items, blocks };
}

export function createBlockListByOwnerOp(ctx: PluginContext, resolveScope: ResolveScope): OperationSpec {
  return {
    name: "block.list-by-owner",
    description: "List ordered body blocks for an owner object",
    permission: "block.read",
    entityKind: schema.kind,
    mode: "read",
    scope: "workspace",
    objectRole: "blocks",
    inputSchema: { parse: (raw) => parseOwnerInput(raw) },
    async handler(raw, context) {
      const backend = ctx.get(graph);
      if (!backend) throw new Error("Missing graph");
      const signal = AbortSignal.any([ctx.signal, context.signal]);
      signal.throwIfAborted();
      const owner = raw as OwnerInput;
      await verifyOwnerAccess(owner, context, signal);
      return readOrderedBlocks(backend, resolveScope(context), owner.id, signal);
    },
  };
}
