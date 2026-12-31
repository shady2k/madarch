import type { Graph, Scope } from "@madarch/contract-graph";
import type { OperationContext, OperationDescriptor } from "@madarch/contract-operations";
import { isRecord, readSnapshot } from "./graph.ts";
import { closed, nonBlank } from "./input-schema.ts";

export const relationScopeInput = closed(
  {
    origin: closed({ entityKind: nonBlank, id: nonBlank }, ["entityKind", "id"]),
    key: nonBlank,
    direction: { type: "string", enum: ["in", "out"] },
  },
  ["origin", "key", "direction"],
);

const detailFor = (reads: readonly OperationDescriptor[], entityKind: string) =>
  reads.find((d) => d.entityKind === entityKind && d.collection?.detail)?.collection?.detail;

export async function verifyParentAccess(
  ref: { readonly entityKind: string; readonly id: string },
  reads: readonly OperationDescriptor[],
  invoke: NonNullable<OperationContext["invoke"]>,
  signal: AbortSignal,
): Promise<void> {
  const detail = detailFor(reads, ref.entityKind);
  if (!detail || !reads.some((d) => d.name === detail.operation)) throw new Error("Parent context unavailable");
  const result = await invoke(detail.operation, { [detail.inputField]: ref.id }, signal);
  if (!isRecord(result)) throw new Error("Parent context not found");
  const entity = detail.entityField ? result[detail.entityField] : result;
  if (!isRecord(entity) || entity[detail.idField] !== ref.id) throw new Error("Parent context not found");
}

export async function readRelatedIds(
  backend: Graph,
  scope: Scope,
  relation: {
    readonly origin: Parameters<typeof verifyParentAccess>[0];
    readonly key: string;
    readonly direction: "in" | "out";
  },
  reads: readonly OperationDescriptor[],
  invoke: NonNullable<OperationContext["invoke"]>,
  signal: AbortSignal,
): Promise<ReadonlySet<string>> {
  const { origin, key, direction } = relation;
  await verifyParentAccess(origin, reads, invoke, signal);
  const snap = await readSnapshot(backend, scope, signal, 200, { edgeEndpointId: origin.id, limit: 500 });
  const ids = new Set<string>();
  for (const edge of snap.edges.values()) {
    const [anchor, target] = direction === "out" ? [edge.fromId, edge.toId] : [edge.toId, edge.fromId];
    if (edge.active && edge.relationType === key && anchor === origin.id) ids.add(target);
  }
  return ids;
}
