import type { GraphTransaction, Justification, Scope, WriteGap } from "@madarch/contract-graph";
import { isVisible } from "./placement.ts";

type Row = Readonly<Record<string, unknown>>;
export type NodeWritePolicy = (node: Row) =>
  | Readonly<{
      requirementCoverage?: boolean;
      fragmentField?: string | undefined;
      referenceFields: readonly string[];
      requiredReferenceFields?: readonly string[];
      allowedReferenceTargets?: Readonly<Record<string, readonly string[]>>;
      registeredTarget: (type: unknown) => boolean;
      requiredRelations: readonly {
        relation: string;
        targets: readonly string[];
        count: number;
        parent?: boolean;
        incoming?: boolean;
      }[];
    }>
  | undefined;
type ProofState = { tx: GraphTransaction; rows: Map<string, Justification>; at: number };
const object = (value: unknown): Row =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Row) : {};
const body = (row: Justification) => object(object(row.fact)["value"]);
const kind = (row: Justification) => object(row.fact)["kind"];
const live = (row: Justification, at: number) => !row.revokedAt && isVisible(row, at);
const isStatement = (value: Row) => value["entityType"] === "statement";

function referenceItems(value: unknown): readonly unknown[] | undefined {
  if (value == null) return [];
  try {
    const data: unknown = typeof value === "string" ? JSON.parse(value) : value;
    return Array.isArray(data) ? data : undefined;
  } catch {
    return undefined;
  }
}

type Rules = NonNullable<ReturnType<NodeWritePolicy>>;
const invalidReference = (entityId: string, field: string, fix: string): WriteGap => ({
  code: "invalid_target_ref",
  entityId,
  field,
  fix,
});
function allowedTargetFix(allowed: readonly string[] | undefined): string {
  return allowed
    ? `Choose an existing ${allowed.join(", ")} in this workspace.`
    : "Choose an existing entity of a registered type in this workspace.";
}

function targetTypeGap(id: string, field: string, path: string, target: Row | undefined, rules: Rules) {
  const allowed = rules.allowedReferenceTargets?.[field];
  if (!target || !rules.registeredTarget(target["entityType"]))
    return invalidReference(id, path, allowedTargetFix(allowed));
  if (allowed && !allowed.some((type) => type === target["entityType"]))
    return invalidReference(
      id,
      path,
      `Entity type "${String(target["entityType"])}" is not allowed for ${field}. ${allowedTargetFix(allowed)}`,
    );
  return undefined;
}

async function itemTargetGap(
  state: ProofState,
  id: string,
  field: string,
  index: number,
  ref: unknown,
  rules: Rules,
): Promise<WriteGap | undefined> {
  const path = `${field}[${String(index)}].targetRef`;
  const allowed = rules.allowedReferenceTargets?.[field];
  if (ref === undefined)
    return rules.requiredReferenceFields?.includes(field)
      ? invalidReference(id, path, `Provide targetRef. ${allowedTargetFix(allowed)}`)
      : undefined;
  if (typeof ref !== "string" || !ref.trim())
    return invalidReference(id, path, `Provide a nonblank targetRef. ${allowedTargetFix(allowed)}`);
  return targetTypeGap(id, field, path, await node(state, ref), rules);
}

async function fieldGaps(state: ProofState, id: string, field: string, items: readonly unknown[], rules: Rules) {
  const gaps: WriteGap[] = [];
  for (const [index, item] of items.entries()) {
    const gap = await itemTargetGap(state, id, field, index, object(item)["targetRef"], rules);
    if (gap) gaps.push(gap);
  }
  return gaps;
}
const visibleEdge = (state: ProofState, edge: Justification) =>
  kind(edge) === "edge" && live(edge, state.at) && body(edge)["active"] !== false;
function relationTarget(state: ProofState, edge: Justification, id: string, relation: string, incoming = false) {
  const v = body(edge);
  if (!visibleEdge(state, edge)) return undefined;
  const to = v[incoming ? "fromId" : "toId"];
  return v[incoming ? "toId" : "fromId"] === id && v["relationType"] === relation && typeof to === "string"
    ? to
    : undefined;
}
async function matchingParents(
  state: ProofState,
  edges: readonly Justification[],
  id: string,
  rule: Rules["requiredRelations"][number],
) {
  const found = new Map<string, Row>();
  for (const edge of edges) {
    const to = relationTarget(state, edge, id, rule.relation, rule.incoming);
    if (!to || found.has(to)) continue;
    const value = await node(state, to);
    if (value && rule.targets.some((type) => type === value["entityType"])) found.set(to, value);
  }
  return found;
}
async function relationGaps(
  state: ProofState,
  id: string,
  rules: Rules,
  policy: NodeWritePolicy,
  ancestors: ReadonlySet<string>,
): Promise<WriteGap[]> {
  if (ancestors.has(id)) return [{ code: "missing_relation", entityId: id, fix: "Remove the cyclic ownership link." }];
  const path = new Set([...ancestors, id]);
  const gaps: WriteGap[] = [];
  if (!rules.requiredRelations.length) return gaps;
  const edges = [...(await proofEdges(state, id))];
  for (const { relation, targets, count, parent, incoming } of rules.requiredRelations) {
    const matches = await matchingParents(state, edges, id, { relation, targets, count, incoming: Boolean(incoming) });
    for (const [to, target] of matches) {
      const required = parent && policy({ ...target, status: "active" });
      if (required) gaps.push(...(await relationGaps(state, to, required, policy, path)));
    }
    if (matches.size !== count)
      gaps.push({
        code: "missing_relation",
        entityId: id,
        field: relation,
        fix: `Link exactly ${String(count)} existing ${targets.join(" or ")} via ${relation}.`,
      });
  }
  return gaps;
}
const freshFragment = (value: Row, field: string) =>
  isStatement(value) && value["fragmentField"] === field && value["freshness"] === "fresh";
async function verifiedFragmentSteps(state: ProofState, id: string, field: string) {
  const steps = new Set<unknown>();
  for (const edge of await proofEdges(state, id)) {
    const target = relationTarget(state, edge, id, "has-statement");
    if (!target || !(await grounded(state, target))) continue;
    const statement = await node(state, target);
    if (statement && freshFragment(statement, field)) steps.add(statement["fragmentStepId"] ?? null);
  }
  return steps;
}

const STATEMENT_ID_HINT =
  'compute <statementId> as "statement-" + SHA-256 hex of UTF-8 JSON.stringify([name, null]) (see madarch agent-guide)';
const EXAMPLE_GROUND_EVIDENCE = {
  source: "<source>",
  path: "<path>",
  commitSha: "<sha>",
  verifiedAt: "<iso-timestamp>",
  lineStart: 1,
  lineEnd: 1,
  digest: "<sha256>",
};
const EXAMPLE_STATEMENT_BASE = {
  requestId: "proof-1",
  name: "proof-1",
  page: "fill",
  section: null,
  order: 0,
  text: "The source describes this step",
  language: "en",
  author: "agent",
  authorKind: "agent",
  availability: "available",
  support: "supported",
  acceptance: "proposed",
  freshness: "fresh",
  staleReason: null,
};

function fragmentFix(id: string, field: string, step: unknown): string {
  const stepId = typeof step === "string" ? step : null;
  const target = stepId ? `${field} step ${stepId}` : field;
  const example = JSON.stringify({
    writes: [
      {
        operation: "statement.upsert",
        input: { ...EXAMPLE_STATEMENT_BASE, fragmentField: field, fragmentStepId: stepId },
      },
      {
        operation: "statement.relation.link",
        input: {
          requestId: "proof-1-source",
          relationType: "grounded-in",
          fromId: "<statementId>",
          toId: "<sourceId>",
          evidence: EXAMPLE_GROUND_EVIDENCE,
        },
      },
      {
        operation: "statement.relation.link",
        input: {
          requestId: "proof-1-link",
          relationType: "has-statement",
          fromId: id,
          toId: "<statementId>",
          evidence: "<statementId>",
        },
      },
    ],
  });
  return `Use graph.apply-evidence (the single atomic write path) to link a fresh source-grounded or owner-approved statement to ${target}: statement -> grounded-in -> entity/relations (${STATEMENT_ID_HINT}, or reuse an already confirmed statement ID). Example: ${example}.`;
}

async function fragmentGaps(state: ProofState, id: string, field: string, value: Row): Promise<WriteGap[]> {
  const verified = await verifiedFragmentSteps(state, id, field);
  const items = referenceItems(value[field]) ?? [];
  const steps = items.length ? items.map((item) => object(item)["id"]) : [null];
  return steps
    .filter((step) => !verified.has(step))
    .map((step) => ({
      code: "unverified_evidence",
      entityId: id,
      field,
      fix: fragmentFix(id, field, step),
    }));
}

async function referenceGaps(state: ProofState, row: Justification, policy: NodeWritePolicy) {
  const value = body(row);
  const rules = policy(value);
  const id = value["id"];
  if (!rules || typeof id !== "string") return [];
  const gaps: WriteGap[] = [];
  for (const field of rules.referenceFields) {
    const items = referenceItems(value[field]);
    if (items) gaps.push(...(await fieldGaps(state, id, field, items, rules)));
    else gaps.push(invalidReference(id, field, "Supply a valid array of diagram entries."));
  }
  gaps.push(...(await relationGaps(state, id, rules, policy, new Set())));
  if (rules.fragmentField) gaps.push(...(await fragmentGaps(state, id, rules.fragmentField, value)));
  return gaps;
}

const deterministicNode = (row: Justification, state: ProofState) =>
  kind(row) === "node" && live(row, state.at) && body(row)["fillMode"] === "deterministic";
const isRequirement = (value: Row | undefined) => value?.["entityType"] === "requirement";
export async function markCoverageGaps(tx: GraphTransaction, rows: readonly Justification[], policy?: NodeWritePolicy) {
  const state: ProofState = { tx, rows: new Map(rows.map((row) => [row.id, row])), at: Date.now() };
  const result: Justification[] = [];
  for (const row of rows) result.push(await markCoverage(state, row, policy));
  return result;
}
async function markCoverage(state: ProofState, row: Justification, policy?: NodeWritePolicy) {
  const value = body(row);
  const id = value["id"];
  if (!deterministicNode(row, state) || typeof id !== "string" || !policy?.(value)?.requirementCoverage) return row;
  for (const edge of await proofEdges(state, id)) {
    const target = await node(state, relationTarget(state, edge, id, "satisfies"));
    if (isRequirement(target)) return row;
  }
  return { ...row, fact: { ...object(row.fact), coverageGap: "functional-requirement" } };
}

export async function validateReferences(
  tx: GraphTransaction,
  rows: readonly Justification[],
  policy?: NodeWritePolicy,
) {
  if (!policy) return [];
  const state: ProofState = { tx, rows: new Map(rows.map((row) => [row.id, row])), at: Date.now() };
  const gaps: WriteGap[] = [];
  for (const row of rows) {
    if (kind(row) === "node" && live(row, state.at)) gaps.push(...(await referenceGaps(state, row, policy)));
  }
  return gaps;
}

export function needsEvidence(scope: Scope, row: Justification) {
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

async function nodeRow({ tx, rows, at }: ProofState, id: unknown) {
  if (typeof id !== "string" || !id) return undefined;
  const key = `node:${id}`;
  const row = rows.get(key) ?? (await tx.getByIds([key]))[0];
  return row && kind(row) === "node" && live(row, at) && body(row)["id"] === id ? row : undefined;
}

async function node(state: ProofState, id: unknown) {
  const row = await nodeRow(state, id);
  return row ? body(row) : undefined;
}

const delegatedAudit = (audit: NonNullable<Scope["audit"]>) => Boolean(audit.runId || audit.issuedBy || audit.causedBy);
export function authorizedOwner(scope: Scope) {
  const audit = scope.audit;
  return Boolean(
    audit &&
    !delegatedAudit(audit) &&
    (audit.actor.kind === "user" || (audit.actor.kind === "system" && audit.actor.id === "local")) &&
    audit.effectivePrincipal.scope.permissions.includes("workspace.owner") &&
    !audit.effectivePrincipal.scope.allowedOperations,
  );
}

const acceptedDecision = (value: Row) =>
  isStatement(value)
    ? value["acceptance"] === "accepted"
    : value["entityType"] === "adr" && value["status"] === "accepted";
async function ownerApproved(state: ProofState, id: string, value: Row) {
  if (!acceptedDecision(value)) return false;
  const key = `node:${id}`;
  const row = state.rows.get(key) ?? (await state.tx.getByIds([key]))[0];
  const approval = object(object(row?.fact)["ownerApproval"]);
  return typeof value["version"] === "number" && approval["version"] === value["version"];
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
  if (!statement || statement["acceptance"] === "rejected") return false;
  if (await ownerApproved(state, id, statement)) return true;
  if (!isStatement(statement)) return false;
  for (const row of await proofEdges(state, id)) if (await verifiedGround(state, row, id)) return true;
  return false;
}

const ownerNode = (row: Justification, value: Row) =>
  !isStatement(value) &&
  value["fillMode"] !== "agent" &&
  value["authorKind"] !== "agent" &&
  (object(row.fact)["ownerCreated"] === true || value["createdBy"] === "local");

async function confirmed(state: ProofState, id: unknown) {
  const row = await nodeRow(state, id);
  if (!row) return false;
  const value = body(row);
  const evidence = object(value["evidence"]);
  if (value["fillMode"] === "deterministic") return validSourceEvidence(evidence);
  if (ownerNode(row, value)) return true;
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
  const gaps: WriteGap[] = [];
  const gap = (entityId: string): WriteGap => ({
    code: "unverified_evidence",
    entityId,
    fix: `Use graph.apply-evidence (the single atomic write path): create statement -> link grounded-in to a verified source -> write entities/relations with evidence set to that statement ID (${STATEMENT_ID_HINT}, or reuse an already confirmed statement ID). Example: {"writes":[{"operation":"statement.upsert","input":{"requestId":"proof-1","name":"proof-1","page":"fill","section":null,"order":0,"text":"The source describes a service","language":"en","author":"agent","authorKind":"agent","availability":"available","support":"supported","acceptance":"proposed","freshness":"fresh","staleReason":null}},{"operation":"statement.relation.link","input":{"requestId":"proof-1-source","relationType":"grounded-in","fromId":"<statementId>","toId":"<sourceId>","evidence":{"source":"<source>","path":"<path>","commitSha":"<sha>","verifiedAt":"<iso-timestamp>","lineStart":1,"lineEnd":1,"digest":"<sha256>"}}},{"operation":"service.upsert","input":{"requestId":"proof-1-parent","name":"proof-1","evidence":"<statementId>"}}]}.`,
  });
  if (!rows.some((row) => needsEvidence(scope, row))) return gaps;
  const state: ProofState = { tx, rows: new Map(), at: Date.now() };
  const pending: string[] = [];
  for (const row of rows) {
    if (!(await acceptRow(state, scope, row, pending))) {
      gaps.push(gap(row.id));
      continue;
    }
    state.rows.set(row.id, row);
  }
  if (!deferredStatements) {
    for (const id of pending) if (!(await grounded(state, id))) gaps.push(gap(id));
  }
  return gaps;
}
