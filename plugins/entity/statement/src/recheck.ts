import { PublicOperationError } from "@madarch/contract-operations";
import { operationActor } from "@madarch/contract-operations";
import type { Edge, Node } from "@madarch/entity-runtime";
import { dependentRows } from "./queries.ts";
import { edgesAt, object, record, string, type Access, type Data } from "./sources.ts";

const INPUT_KEYS = new Set(["sourceId", "requestId", "commitSha", "reason", "checks"]);
const CHECK_KEYS = new Set(["edgeId", "statementId", "outcome", "digest", "reason"]);
const OUTCOMES = ["unchanged", "changed", "missing", "unavailable"] as const;
type Outcome = (typeof OUTCOMES)[number];
type Check = {
  edgeId?: string;
  statementId?: string;
  outcome: Outcome;
  digest?: string | null;
  reason?: string;
};
type Row = { node: Node; edge: Edge };
function assertKeys(v: Data, allowed: ReadonlySet<string>) {
  const unknown = Object.keys(v).find((key) => !allowed.has(key));
  if (unknown) throw new PublicOperationError("statement_recheck_invalid");
}
function parseCheck(v: Data): Check {
  assertKeys(v, CHECK_KEYS);
  const value = string(v["outcome"]);
  const outcome = OUTCOMES.find((candidate) => candidate === value);
  if (outcome === undefined) throw new PublicOperationError("statement_recheck_invalid");
  return { outcome, ...checkFields(v) };
}
function checkFields(v: Data): Omit<Check, "outcome"> {
  const { edgeId, statementId, reason } = v;
  const fields = {
    ...(edgeId === undefined ? {} : { edgeId: string(edgeId) }),
    ...(statementId === undefined ? {} : { statementId: string(statementId) }),
    ...(reason === undefined ? {} : { reason: string(reason) }),
  };
  const digest = v["digest"];
  return { ...fields, ...(digest === undefined ? {} : { digest: digest === null ? null : string(digest) }) };
}
export function recheckInput(input: unknown) {
  const v = record(input ?? {});
  assertKeys(v, INPUT_KEYS);
  const checks = v["checks"];
  if (!Array.isArray(checks) || !checks.length) throw new PublicOperationError("statement_recheck_invalid");
  const rawCommit = v["commitSha"];
  const commit = rawCommit === undefined ? undefined : string(rawCommit);
  const rawReason = v["reason"];
  const reason = rawReason === undefined ? undefined : string(rawReason);
  return {
    sourceId: string(v["sourceId"]),
    requestId: string(v["requestId"]),
    ...(commit === undefined ? {} : { commitSha: commit }),
    ...(reason === undefined ? {} : { reason }),
    checks: checks.map((check) => parseCheck(record(check))),
  };
}
function selected(rows: readonly Row[], check: Check): Row[] {
  const matched = rows.filter((row) =>
    check.edgeId ? row.edge.id === check.edgeId : row.node.id === check.statementId,
  );
  if (!matched.length) throw new PublicOperationError("statement_grounded_evidence_unknown");
  return matched;
}
function nextEvidence(edge: Edge, check: Check, commit: string | undefined) {
  const previous = object(edge["evidence"]) ? edge["evidence"] : {};
  const oldCommit = previous["commitSha"];
  const commitSha = commit ?? oldCommit;
  const { digest: oldDigest, ...metadata } = previous;
  const digest = check.digest === undefined ? oldDigest : check.digest;
  return { metadata, commitSha, oldCommit, oldDigest, digest };
}
function refreshed(edge: Edge, check: Check, commit: string | undefined, at: string, actor: string) {
  const { metadata, commitSha, oldCommit, oldDigest, digest } = nextEvidence(edge, check, commit);
  const nextDigest = digest ?? null;
  if (commitSha === oldCommit && nextDigest === (oldDigest ?? null)) return undefined;
  return {
    ...edge,
    evidence: {
      ...metadata,
      verifiedAt: at,
      ...(nextDigest === null ? {} : { digest: nextDigest }),
      ...(commitSha === undefined ? {} : { commitSha }),
    },
    version: Number(edge["version"] ?? 0) + 1,
    updatedAt: at,
    updatedBy: actor,
  };
}
function staleDelta(node: Node, check: Check, fallback?: string) {
  const next = {
    freshness: "stale",
    availability: check.outcome === "changed" ? "changed" : check.outcome,
    staleReason: check.reason ?? fallback ?? null,
  };
  return Object.entries(next).every(([key, value]) => Object.is(node[key], value)) ? undefined : next;
}
type Updates = { nodes: Map<string, Node>; edges: Map<string, Edge> };
type Context = { input: ReturnType<typeof recheckInput>; now: string; actor: string; updates: Updates };
function applyCheck(check: Check, rows: readonly Row[], context: Context) {
  for (const row of selected(rows, check)) {
    if (check.outcome === "unchanged") {
      const edge = refreshed(row.edge, check, context.input.commitSha, context.now, context.actor);
      if (edge) context.updates.edges.set(edge.id, edge);
      continue;
    }
    const delta = staleDelta(row.node, check, context.input.reason);
    if (!delta) continue;
    context.updates.nodes.set(row.node.id, {
      ...row.node,
      ...delta,
      version: Number(row.node["version"]) + 1,
      updatedAt: context.now,
      updatedBy: context.actor,
    });
  }
}
export async function recheck(a: Access, raw: Data) {
  const i = recheckInput(raw);
  const rows = await dependentRows(a, i.sourceId, await edgesAt(a, i.sourceId));
  const context: Context = {
    input: i,
    now: a.now(),
    actor: operationActor(a.context),
    updates: { nodes: new Map(), edges: new Map() },
  };
  for (const check of i.checks) applyCheck(check, rows, context);
  const { nodes, edges } = context.updates;
  const changes = [
    ...[...nodes.values()].map((value) => ({ kind: "node" as const, value })),
    ...[...edges.values()].map((value) => ({ kind: "edge" as const, value })),
  ];
  a.signal.throwIfAborted();
  if (!changes.length)
    return { outcome: "committed", checked: i.checks.length, refreshedEdgeIds: [], invalidatedIds: [] };
  const result = await a.graph.apply(a.scope, i.requestId, changes, a.signal);
  if (result.outcome !== "committed") return result;
  return {
    ...result,
    checked: i.checks.length,
    refreshedEdgeIds: [...edges.keys()].sort(),
    invalidatedIds: [...nodes.keys()].sort(),
  };
}
