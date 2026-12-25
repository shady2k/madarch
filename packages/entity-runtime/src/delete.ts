import type { EntitySchema } from "./schema.ts";
import { safeApply, type Access, type Runtime } from "./graph.ts";

type DeleteInput = { id: string; requestId: string; expectedVersion: number };
export const deleteEntity = (rt: Runtime, s: Pick<EntitySchema, "prefix" | "keyEdge">) => (raw: unknown, a: Access) => {
  const { requestId, ...target } = raw as DeleteInput;
  return safeApply(rt.graph, a.scope, requestId, [], a.signal, {
    ...target,
    entityType: s.prefix,
    ...(s.keyEdge && { ownedEdge: { relationType: s.keyEdge.relationType, side: s.keyEdge.side } }),
  });
};
