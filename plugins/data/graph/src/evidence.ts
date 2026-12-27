import type { GraphTransaction, Justification, Scope } from "@madarch/contract-graph";
import { isVisible } from "./placement.ts";

type Row = Readonly<Record<string, unknown>>;
type ProofState = { tx: GraphTransaction; rows: Map<string, Justification>; at: number };
const object = (value: unknown): Row =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Row) : {};
const body = (row: Justification) => object(object(row.fact)["value"]);
const kind = (row: Justification) => object(row.fact)["kind"];
const live = (row: Justification, at: number) => !row.revokedAt && isVisible(row, at);
const isStatement = (value: Row) => value["entityType"] === "statement";

function needsEvidence(scope: Scope, row: Justification) {
  const { audit } = scope;
  const value = body(row);
  if (audit && (audit.via === "cli" || audit.via === "mcp" || audit.actor.kind === "agent")) return true;
  return value["fillMode"] === "agent" || (isStatement(value) && value["authorKind"] === "agent");
}

const locatorKeys = ["source", "path", "commitSha"];
const locatorFields = (locator: Row) =>
  locatorKeys.every((key) => {
    const value = locator[key];
    return typeof value === "string" && value.trim() !== "";
  });
const sameLocator = (locator: Row, source: Row) =>
  locatorFields(locator) && locatorKeys.every((key) => locator[key] === source[key]);
function validSourceEvidence(evidence: Row) {
  const { digest, lineStart, lineEnd } = evidence;
  return (
    locatorFields(evidence) &&
    typeof digest === "string" &&
    /^[a-f\d]{64}$/i.test(digest) &&
    Number.isSafeInteger(lineStart) &&
    Number.isSafeInteger(lineEnd) &&
    Number(lineStart) > 0 &&
    Number(lineEnd) >= Number(lineStart)
  );
}

function sourceFragments(source: Row, evidence: Row) {
  const sourceEvidence = object(source["evidence"]);
  if (source["fillMode"] !== "deterministic" || !sameLocator(evidence, sourceEvidence)) return [];
  const offset = source["sourceLineStart"] ?? sourceEvidence["lineStart"];
  const { lineStart, lineEnd } = evidence;
  if (![offset, lineStart, lineEnd].every(Number.isSafeInteger)) return [];
  const start = Number(lineStart) - Number(offset);
  const end = Number(lineEnd) - Number(offset);
  return [source["content"], source["code"]].map((text) =>
    typeof text === "string" ? lineSlice(text, start, end) : undefined,
  );
}

function lineSlice(text: string, start: number, end: number) {
  const lines = text.split(/\r?\n/);
  if (start < 0 || end < start || end >= lines.length) return undefined;
  return lines.slice(start, end + 1).join("\n");
}

async function node({ tx, rows, at }: ProofState, id: unknown) {
  if (typeof id !== "string" || !id) return undefined;
  const key = `node:${id}`;
  const row = rows.get(key) ?? (await tx.getByIds([key]))[0];
  return row && kind(row) === "node" && live(row, at) && body(row)["id"] === id ? body(row) : undefined;
}

async function locator(state: ProofState, id: unknown, evidence: Row) {
  const source = await node(state, id);
  if (!source) return false;
  for (const fragment of sourceFragments(source, evidence)) {
    if (!fragment?.trim()) continue;
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(fragment));
    const hex = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
    if (hex === evidence["digest"]) return true;
  }
  return false;
}

const grounds = (value: Row) => value["relationType"] === "grounded-in" && value["active"] === true;
async function verifiedGround(state: ProofState, row: Justification, statementId: unknown) {
  const edge = body(row);
  const evidence = object(edge["evidence"]);
  return (
    grounds(edge) &&
    edge["fromId"] === statementId &&
    live(row, state.at) &&
    (await locator(state, edge["toId"], evidence))
  );
}

async function proofEdges(state: ProofState, id: string) {
  const existing = await state.tx.liveEdges?.(id, new Date(state.at).toISOString());
  const edges = new Map(existing?.map((row) => [row.id, row]));
  for (const row of state.rows.values()) edges.set(row.id, row);
  return edges.values();
}

async function grounded(state: ProofState, id: unknown) {
  if (typeof id !== "string") return false;
  const statement = await node(state, id);
  if (!statement || !isStatement(statement) || statement["acceptance"] === "rejected") return false;
  for (const row of await proofEdges(state, id)) if (await verifiedGround(state, row, id)) return true;
  return false;
}

async function confirmed(state: ProofState, id: unknown) {
  const value = await node(state, id);
  if (!value) return false;
  const evidence = object(value["evidence"]);
  if (value["fillMode"] === "deterministic") return validSourceEvidence(evidence);
  return grounded(state, isStatement(value) ? id : value["evidence"]);
}

async function backed(state: ProofState, row: Justification) {
  const value = body(row);
  const statementId = value["evidence"];
  if (kind(row) !== "edge") return grounded(state, statementId);
  if (grounds(value)) {
    const statement = await node(state, value["fromId"]);
    return Boolean(statement && isStatement(statement) && (await verifiedGround(state, row, value["fromId"])));
  }
  return (
    (await grounded(state, statementId)) &&
    (await confirmed(state, value["fromId"])) &&
    (await confirmed(state, value["toId"]))
  );
}

function pendingStatement(row: Justification, value: Row) {
  return kind(row) === "node" && isStatement(value);
}

async function acceptRow(state: ProofState, scope: Scope, row: Justification, pending: string[]) {
  const value = body(row);
  if (!needsEvidence(scope, row) || row.revokedAt || value["active"] === false) return true;
  if (!pendingStatement(row, value)) return backed(state, row);
  const id = value["id"];
  if (typeof id !== "string" || row.id !== `node:${id}` || value["acceptance"] !== "proposed") return false;
  pending.push(id);
  return true;
}

/** Dependencies must already exist in the transaction or precede their consumer in this batch. */
export async function validateEvidence(
  tx: GraphTransaction,
  scope: Scope,
  rows: readonly Justification[],
  deferredStatements: boolean,
) {
  if (!rows.some((row) => needsEvidence(scope, row))) return true;
  const state: ProofState = { tx, rows: new Map(), at: Date.now() };
  const pending: string[] = [];
  for (const row of rows) {
    if (!(await acceptRow(state, scope, row, pending))) return false;
    state.rows.set(row.id, row);
  }
  if (!deferredStatements) {
    for (const id of pending) if (!(await grounded(state, id))) return false;
  }
  return true;
}
