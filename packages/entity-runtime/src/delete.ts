import { safeApply, type Access, type Runtime } from "./graph.ts";

type DeleteInput = { id: string; requestId: string; expectedVersion: number };
export const deleteEntity = (rt: Runtime, entityType: string) => (raw: unknown, a: Access) => {
  const { requestId, ...target } = raw as DeleteInput;
  return safeApply(rt.graph, a.scope, requestId, [], a.signal, { ...target, entityType });
};
