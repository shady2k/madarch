import { safeApply, type Access, type Runtime } from "./graph.ts";
import { integer, record, string } from "./schema.ts";
export function parseDelete(raw: unknown) {
  const { id, requestId, expectedVersion, ...extra } = record(raw);
  const version = integer(expectedVersion, 0, 1, Number.MAX_SAFE_INTEGER, "expectedVersion");
  if (!version || Object.keys(extra).length) throw new Error("Invalid delete input");
  return { id: string(id), requestId: string(requestId), expectedVersion: version };
}
export const deleteEntity = (rt: Runtime, entityType: string) => (raw: unknown, a: Access) => {
  const { requestId, ...target } = parseDelete(raw);
  return safeApply(rt.graph, a.scope, requestId, [], a.signal, { ...target, entityType });
};
