import { string, type EntitySchema } from "./schema.ts";
import { safeApply, type Access, type RecordData, type Runtime } from "./graph.ts";

export const deleteEntity =
  (rt: Runtime, s: Pick<EntitySchema, "prefix" | "keyEdge">) => (input: RecordData, a: Access) => {
    const id = string(input["id"]);
    const requestId = string(input["requestId"]);
    const expectedVersion = input["expectedVersion"];
    if (typeof expectedVersion !== "number" || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
      throw new Error("Invalid expectedVersion");
    }
    return safeApply(rt.graph, a.scope, requestId, [], a.signal, {
      id,
      expectedVersion,
      entityType: s.prefix,
      ...(s.keyEdge && { ownedEdge: { relationType: s.keyEdge.relationType, side: s.keyEdge.side } }),
    });
  };
