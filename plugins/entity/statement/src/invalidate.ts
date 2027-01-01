import { PublicOperationError } from "@madarch/contract-operations";
import { operationActor } from "@madarch/contract-operations";
import type { Edge, Node } from "@madarch/entity-runtime";
import { availability } from "./schema.ts";
import { dependentRows } from "./queries.ts";
import { edgesAt, evidenceRecord, string, type Access, type Data } from "./sources.ts";

function invalidationAvailability(i: Data) {
  const value = i["availability"];
  if (value === undefined) return undefined;
  const status = string(value);
  const option = availability.values.find((candidate) => candidate === status);
  if (option === undefined) throw new PublicOperationError("statement_availability_invalid");
  return option;
}
function input(i: Data) {
  const status = invalidationAvailability(i);
  const source = string(i["sourceId"]);
  const requestId = string(i["requestId"]);
  const { commitSha, digest, reason } = i;
  return {
    source,
    requestId,
    commit: commitSha === undefined ? undefined : string(commitSha),
    digest: digest === undefined ? undefined : string(digest),
    status,
    reason: reason === undefined ? undefined : string(reason),
  };
}
type Input = ReturnType<typeof input>;
function differs(e: Edge, i: Input) {
  const ev = e["evidence"];
  const anchor = evidenceRecord(ev);
  if (i.status !== undefined && i.status !== "available") return true;
  if (i.digest !== undefined) return i.digest !== anchor["digest"];
  if (i.commit !== undefined) return false;
  return i.status === undefined;
}
function patch(n: Node, i: Input) {
  const next = { freshness: "stale", availability: i.status ?? "changed", staleReason: i.reason ?? null };
  return Object.entries(next).every(([k, v]) => Object.is(n[k], v)) ? undefined : next;
}
export async function invalidate(a: Access, raw: Data) {
  const i = input(raw);
  const rows = await dependentRows(a, i.source, await edgesAt(a, i.source));
  const now = a.now();
  const changes = rows.flatMap(({ node, edge }) => {
    const delta = differs(edge, i) ? patch(node, i) : undefined;
    if (!delta) return [];
    const value = {
      ...node,
      ...delta,
      version: Number(node["version"]) + 1,
      updatedAt: now,
      updatedBy: operationActor(a.context),
    };
    return [{ kind: "node", value }];
  });
  a.signal.throwIfAborted();
  if (!changes.length) return { outcome: "committed", invalidatedIds: [] };
  const result = await a.graph.apply(a.scope, i.requestId, changes, a.signal);
  if (result.outcome !== "committed") return result;
  return { ...result, invalidatedIds: [...new Set(changes.map(({ value }) => value.id))].sort() };
}
