import type { Graph, Scope } from "@madarch/contract-graph";
import type { OperationContext, OperationDescriptor } from "@madarch/contract-operations";
import { z } from "zod";
import { readSnapshot } from "./graph.ts";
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

type ReadErrors = { readonly unavailable: string; readonly notFound: string };

export async function verifyEntityRead(
  ref: { readonly entityKind: string; readonly id: string },
  reads: readonly OperationDescriptor[],
  invoke: OperationContext["invoke"],
  signal: AbortSignal,
  errors: ReadErrors,
): Promise<void> {
  const detail = detailFor(reads, ref.entityKind);
  if (!invoke || !detail || !reads.some((d) => d.name === detail.operation)) throw new Error(errors.unavailable);
  const result = await invoke(detail.operation, { [detail.inputField]: ref.id }, signal);
  const entity = z.object({ [detail.idField]: z.literal(ref.id) });
  const response = detail.entityField ? z.object({ [detail.entityField]: entity }) : entity;
  if (!response.safeParse(result).success) throw new Error(errors.notFound);
}

export function verifyParentAccess(
  ref: Parameters<typeof verifyEntityRead>[0],
  reads: readonly OperationDescriptor[],
  invoke: NonNullable<OperationContext["invoke"]>,
  signal: AbortSignal,
): Promise<void> {
  return verifyEntityRead(ref, reads, invoke, signal, {
    unavailable: "Parent context unavailable",
    notFound: "Parent context not found",
  });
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
