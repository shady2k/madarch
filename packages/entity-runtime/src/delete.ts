import type { OperationSpec } from "@madarch/contract-operations";
import { checkAccess, safeApply, type Runtime } from "./graph.ts";
import { integer, record, string } from "./schema.ts";

function parse(input: unknown) {
  const { id, requestId, expectedVersion, ...extra } = record(input);
  if (Object.keys(extra).length) throw new Error("Unexpected delete field");
  const version = integer(expectedVersion, 0, 1, Number.MAX_SAFE_INTEGER, "expectedVersion");
  if (!version) throw new Error("Missing expectedVersion");
  return { id: string(id), requestId: string(requestId), expectedVersion: version };
}
type DeleteRuntime = Pick<Runtime, "graph" | "scope" | "signal">;
export function createDeleteOp(rt: DeleteRuntime, { prefix, kind }: { prefix: string; kind: string }): OperationSpec {
  return {
    name: `${prefix}.delete`,
    description: `Revoke an unrelated ${prefix} without erasing its history`,
    permission: `${prefix}.write`,
    scope: "workspace",
    entityKind: kind,
    mode: "write",
    inputDescription: "Use id and version from get/list; retry unknown with identical input only.",
    inputExample: { id: "entity-id-from-get", requestId: "delete-1", expectedVersion: 1 },
    inputSchema: { parse },
    handler(raw, ctx) {
      const { id, requestId, expectedVersion } = parse(raw);
      const { scope, signal } = checkAccess(rt, ctx);
      return safeApply(rt.graph, scope, requestId, [], signal, { id, expectedVersion, entityType: prefix });
    },
  };
}
