import type { GraphTransaction, Justification, Scope, WriteGap } from "@madarch/contract-graph";
import {
  authorizedOwner,
  bodyOf,
  decisionText,
  extractDeclaredFragments,
  fragmentDigestMatches,
  fragmentDigestWithRefs,
  fragmentTextDigest,
  hasSurfaceOccurrence,
  isAutomationScope,
  isHex64,
  isLive,
  isStmt,
  isTrustedDeterministicImport,
  kindOf,
  nonBlank,
  obj,
  parseFragmentRefs,
  validSourceEvidence,
  verifyDecisionSource,
  quoteBinding,
  verifySourceForApproval,
  verifySourceRow,
  type FragmentContext,
  type FragmentEntityRef,
  type FragmentEntry,
  type GroundBinding,
  type GroundableBlockRule,
  type Row,
} from "./grounding.ts";

export { authorizedOwner, isAutomationScope };

export type NodeWritePolicy = (node: Row) =>
  | Readonly<{
      systemConfig?: boolean;
      requirementCoverage?: boolean;
      published?: boolean;
      groundingBlocks?: readonly GroundableBlockRule[];
      strictAutomationDraft?: boolean;
      supportsNeedsReview?: boolean;
      reviewStatusField?: string;
      fragmentField?: string | undefined;
      referenceFields: readonly string[];
      requiredReferenceFields?: readonly string[];
      allowedReferenceTargets?: Readonly<Record<string, readonly string[]>>;
      registeredTarget: (type: unknown) => boolean;
      requiredRelations: readonly {
        relation: string;
        targets: readonly string[];
        count: number;
        minCount?: boolean;
        parent?: boolean;
        incoming?: boolean;
        requirePublished?: boolean;
        targetContext?: Readonly<
          Record<
            string,
            readonly {
              relation: string;
              target: string;
              incoming?: true;
            }[]
          >
        >;
      }[];
    }>
  | undefined;
type ProofState = { tx: GraphTransaction; rows: Map<string, Justification>; at: number };
const object = obj;
const body = bodyOf;
const kind = kindOf;
const live = isLive;
const isStatement = isStmt;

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
const isNodePublished = (value: Row, policy?: NodeWritePolicy): boolean =>
  policy?.(value)?.published ??
  (value["entityType"] === "adr" ? value["status"] === "accepted" : value["status"] === "active");

const targetMatchesRule = (
  value: Row | undefined,
  rule: Rules["requiredRelations"][number],
  policy?: NodeWritePolicy,
): value is Row =>
  Boolean(
    value &&
    rule.targets.some((type) => type === value["entityType"]) &&
    (!rule.requirePublished || isNodePublished(value, policy)),
  );

async function hasTargetContext(
  state: ProofState,
  id: string,
  steps: NonNullable<Rules["requiredRelations"][number]["targetContext"]>[string],
): Promise<boolean> {
  const [step, ...rest] = steps;
  if (!step) return true;
  for (const edge of await proofEdges(state, id)) {
    const next = relationTarget(state, edge, id, step.relation, step.incoming);
    if (!next || (await node(state, next))?.["entityType"] !== step.target) continue;
    if (await hasTargetContext(state, next, rest)) return true;
  }
  return false;
}

async function matchesTargetContext(
  state: ProofState,
  id: string,
  kind: unknown,
  contexts: Rules["requiredRelations"][number]["targetContext"],
) {
  if (!contexts || typeof kind !== "string" || !Object.hasOwn(contexts, kind)) return true;
  return hasTargetContext(state, id, contexts[kind] ?? []);
}

async function matchingParents(
  state: ProofState,
  edges: readonly Justification[],
  id: string,
  rule: Rules["requiredRelations"][number],
  policy?: NodeWritePolicy,
) {
  const found = new Map<string, Row>();
  for (const edge of edges) {
    const to = relationTarget(state, edge, id, rule.relation, rule.incoming);
    if (!to || found.has(to)) continue;
    const value = await node(state, to);
    if (!targetMatchesRule(value, rule, policy)) continue;
    if (await matchesTargetContext(state, to, value["entityType"], rule.targetContext)) found.set(to, value);
  }
  return found;
}

const relationCountInvalid = (size: number, count: number, minCount?: boolean): boolean =>
  minCount ? size < count : size !== count;

const relationFixMessage = (rule: Rules["requiredRelations"][number]): string => {
  const qualifier = rule.minCount ? "at least" : "exactly";
  const stateNote = rule.requirePublished ? "published " : "";
  const dirNote = rule.incoming ? "incoming " : "";
  return `Link ${qualifier} ${String(rule.count)} ${stateNote}${rule.targets.join(" or ")} via ${dirNote}${rule.relation}.`;
};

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
  for (const rule of rules.requiredRelations) {
    const matches = await matchingParents(state, edges, id, rule, policy);
    for (const [to, target] of matches) {
      const required = rule.parent && policy(target);
      if (required) gaps.push(...(await relationGaps(state, to, required, policy, path)));
    }
    if (relationCountInvalid(matches.size, rule.count, rule.minCount))
      gaps.push({ code: "missing_relation", entityId: id, field: rule.relation, fix: relationFixMessage(rule) });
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
        input: {
          ...EXAMPLE_STATEMENT_BASE,
          fragmentField: field,
          fragmentId: stepId ?? field,
          fragmentStepId: stepId,
          fragmentDigest: "<sha256-of-normalized-fragment>",
        },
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

const freshLinkedStatement = (stmt: Row | undefined): stmt is Row =>
  Boolean(
    stmt &&
    isStatement(stmt) &&
    stmt["freshness"] === "fresh" &&
    stmt["acceptance"] !== "rejected" &&
    stmt["acceptance"] !== "needs-review",
  );

async function linkedGroundStatements(state: ProofState, id: string): Promise<Row[]> {
  const linked: Row[] = [];
  for (const edge of await proofEdges(state, id)) {
    const target = relationTarget(state, edge, id, "has-statement");
    if (!target) continue;
    const stmt = await node(state, target);
    if (freshLinkedStatement(stmt)) linked.push(stmt);
  }
  return linked;
}

async function hasAnyGroundedStatement(
  state: ProofState,
  linked: readonly Row[],
  policy?: NodeWritePolicy,
): Promise<boolean> {
  for (const stmt of linked) {
    if (typeof stmt["id"] === "string" && (await grounded(state, stmt["id"], undefined, policy))) return true;
  }
  return false;
}

async function declaredBlockGaps(
  state: ProofState,
  scope: Scope,
  id: string,
  value: Row,
  blocks: readonly GroundableBlockRule[],
  policy?: NodeWritePolicy,
): Promise<WriteGap[]> {
  const fragments = extractDeclaredFragments(value, blocks);
  const linked = await linkedGroundStatements(state, id);
  if (!fragments.length) {
    return (await hasAnyGroundedStatement(state, linked, policy))
      ? []
      : [{ code: "unverified_evidence", entityId: id, fix: fragmentFix(id, blocks[0]?.field ?? "summary", null) }];
  }
  const gaps: WriteGap[] = [];
  for (const frag of fragments) {
    const gap = await checkSingleFragment(state, scope, id, frag, linked, policy);
    if (gap) gaps.push(gap);
  }
  return gaps;
}

const canReadTargetType = (scope: Scope, target: Row): boolean => {
  const allowed = scope.audit?.effectivePrincipal.scope.types;
  if (!allowed || allowed.includes("*")) return true;
  return typeof target["entityType"] === "string" && allowed.includes(target["entityType"]);
};

const refTargetOk = (scope: Scope, target: Row | undefined, policy?: NodeWritePolicy): boolean =>
  Boolean(target && canReadTargetType(scope, target) && isNodePublished(target, policy));

async function checkSingleRef(
  state: ProofState,
  scope: Scope,
  entityId: string,
  frag: FragmentEntry,
  ref: FragmentEntityRef,
  policy?: NodeWritePolicy,
): Promise<WriteGap | undefined> {
  if (!hasSurfaceOccurrence(frag.text, ref.surface, ref.occurrence ?? 0)) {
    return invalidReference(
      entityId,
      `${frag.field}.fragmentRefs`,
      `Surface "${ref.surface}" (occurrence ${String(ref.occurrence ?? 0)}) is absent in fragment.`,
    );
  }
  if (!refTargetOk(scope, await node(state, ref.targetId), policy)) {
    return invalidReference(
      entityId,
      `${frag.field}.fragmentRefs`,
      `Referenced entity "${ref.targetId}" must exist, be readable, and be published.`,
    );
  }
  return undefined;
}

async function checkFragmentRefList(
  state: ProofState,
  scope: Scope,
  entityId: string,
  frag: FragmentEntry,
  refs: readonly FragmentEntityRef[] | undefined,
  policy?: NodeWritePolicy,
): Promise<WriteGap | undefined> {
  if (!refs)
    return invalidReference(
      entityId,
      `${frag.field}.fragmentRefs`,
      "Supply valid [{targetId, surface, occurrence?}] refs.",
    );
  for (const ref of refs) {
    const gap = await checkSingleRef(state, scope, entityId, frag, ref, policy);
    if (gap) return gap;
  }
  return undefined;
}

const stmtMatchesFrag = (stmt: Row, frag: FragmentEntry): boolean => {
  if (stmt["fragmentField"] !== frag.field) return false;
  const storedId = stmt["fragmentId"] ?? stmt["fragmentStepId"];
  return storedId == null ? frag.id === frag.field : storedId === frag.id;
};

async function evaluateMatchedStatement(
  state: ProofState,
  scope: Scope,
  id: string,
  frag: FragmentEntry,
  stmt: Row,
  policy?: NodeWritePolicy,
): Promise<{ ok?: true; refGap?: WriteGap; expectedDigest: string; matchedDigest: boolean }> {
  const refs = parseFragmentRefs(stmt["fragmentRefs"]);
  const refGap = await checkFragmentRefList(state, scope, id, frag, refs, policy);
  const expectedDigest = await fragmentDigestWithRefs(frag.text, refs);
  if (refGap) return { refGap, expectedDigest, matchedDigest: false };
  if (!(await fragmentDigestMatches(stmt, frag))) return { expectedDigest, matchedDigest: false };
  const fragCtx: FragmentContext = { entityId: id, field: frag.field, id: frag.id, digest: expectedDigest };
  const ok =
    typeof stmt["id"] === "string" &&
    (await grounded(state, stmt["id"], fragCtx, policy, allowsReportedQuote(await node(state, id))));
  return ok ? { ok: true, expectedDigest, matchedDigest: true } : { expectedDigest, matchedDigest: true };
}

function pickFragmentGap(
  id: string,
  frag: FragmentEntry,
  state: { refGap?: WriteGap | undefined; digestMatched: boolean; expected: string },
): WriteGap {
  if (state.refGap) return state.refGap;
  if (!state.digestMatched) {
    return {
      code: "stale_fragment_digest",
      entityId: id,
      field: frag.field,
      fix: `Update statement.fragmentDigest to ${state.expected} for ${frag.field} (${frag.id}) to match the normalized fragment text and refs.`,
    };
  }
  return { code: "unverified_evidence", entityId: id, field: frag.field, fix: fragmentFix(id, frag.field, frag.id) };
}

async function checkSingleFragment(
  state: ProofState,
  scope: Scope,
  id: string,
  frag: FragmentEntry,
  linked: readonly Row[],
  policy?: NodeWritePolicy,
): Promise<WriteGap | undefined> {
  const matching = frag.text.trim() ? linked.filter((stmt) => stmtMatchesFrag(stmt, frag)) : [];
  if (!matching.length) {
    return { code: "unverified_evidence", entityId: id, field: frag.field, fix: fragmentFix(id, frag.field, frag.id) };
  }
  const agg: { refGap?: WriteGap | undefined; digestMatched: boolean; expected: string } = {
    digestMatched: false,
    expected: await fragmentTextDigest(frag.text),
  };
  for (const stmt of matching) {
    const res = await evaluateMatchedStatement(state, scope, id, frag, stmt, policy);
    if (res.ok) return undefined;
    agg.expected = res.expectedDigest;
    if (res.refGap) agg.refGap = res.refGap;
    if (res.matchedDigest) agg.digestMatched = true;
  }
  return pickFragmentGap(id, frag, agg);
}

const hasEvidenceRef = (value: Row): boolean => nonBlank(value["evidence"]);
const canDeferNode = (deferred: boolean, value: Row, rules: Rules): boolean =>
  Boolean(deferred && rules.groundingBlocks?.length && hasEvidenceRef(value));

async function nodeGroundingGaps(
  state: ProofState,
  scope: Scope,
  id: string,
  value: Row,
  rules: Rules,
  deferred: boolean,
  policy?: NodeWritePolicy,
): Promise<WriteGap[]> {
  if (rules.groundingBlocks?.length && requiresGroundingCheck(scope, value, rules)) {
    if (isTrustedDeterministicImport(scope, value)) {
      return [];
    }
    return canDeferNode(deferred, value, rules)
      ? []
      : declaredBlockGaps(state, scope, id, value, rules.groundingBlocks, policy);
  }
  return rules.fragmentField ? fragmentGaps(state, id, rules.fragmentField, value) : [];
}

function requiresGroundingCheck(scope: Scope, value: Row, rules: Rules): boolean {
  if (rules.published ?? value["status"] === "active") return true;
  if (value["fillMode"] === "agent") return true;
  return Boolean(rules.strictAutomationDraft && isAutomationScope(scope));
}

async function referenceGaps(
  state: ProofState,
  scope: Scope,
  row: Justification,
  policy: NodeWritePolicy,
  deferred = false,
) {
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
  gaps.push(...(await nodeGroundingGaps(state, scope, id, value, rules, deferred, policy)));
  if (!canDeferNode(deferred, value, rules)) gaps.push(...(await relationGaps(state, id, rules, policy, new Set())));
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
  scope?: Scope,
  deferred = false,
) {
  if (!policy) return [];
  const state: ProofState = { tx, rows: new Map(rows.map((row) => [row.id, row])), at: Date.now() };
  const gaps: WriteGap[] = [];
  for (const row of rows) {
    if (kind(row) === "node" && live(row, state.at)) {
      gaps.push(
        ...(await referenceGaps(state, scope ?? { graphId: "", subject: "", revision: "" }, row, policy, deferred)),
      );
    }
  }
  return gaps;
}

function queueEdgeDependents(row: Justification, dependents: Set<string>): void {
  const v = body(row);
  if (!row.revokedAt && v["active"] !== false) return;
  for (const side of ["fromId", "toId"] as const) {
    const id = v[side];
    if (typeof id === "string" && id) dependents.add(id);
  }
}

const otherEndpoint = (ev: Row, id: string): string | undefined => {
  const other = ev["fromId"] === id ? ev["toId"] : ev["toId"] === id ? ev["fromId"] : undefined;
  return typeof other === "string" && other ? other : undefined;
};

const nodeUnpublished = (row: Justification, prev: Justification, policy: NodeWritePolicy): boolean =>
  Boolean(row.revokedAt) || (isNodePublished(body(prev), policy) && !isNodePublished(body(row), policy));

const unpublishedNodeId = (
  row: Justification,
  prev: Justification | undefined,
  policy: NodeWritePolicy,
): string | undefined => {
  const id = body(row)["id"];
  return prev && !prev.revokedAt && typeof id === "string" && id && nodeUnpublished(row, prev, policy) ? id : undefined;
};

async function queueUnpublishedTargetDependents(
  state: ProofState,
  row: Justification,
  prev: Justification | undefined,
  policy: NodeWritePolicy,
  dependents: Set<string>,
): Promise<void> {
  const id = unpublishedNodeId(row, prev, policy);
  if (!id) return;
  for (const edge of await proofEdges(state, id)) {
    const other = visibleEdge(state, edge) ? otherEndpoint(body(edge), id) : undefined;
    if (other) dependents.add(other);
  }
}

async function collectDependentIds(
  state: ProofState,
  rows: readonly Justification[],
  priorMap: ReadonlyMap<string, Justification>,
  policy: NodeWritePolicy,
): Promise<Set<string>> {
  const dependents = new Set<string>();
  for (const row of rows) {
    if (kind(row) === "edge") queueEdgeDependents(row, dependents);
    else if (kind(row) === "node")
      await queueUnpublishedTargetDependents(state, row, priorMap.get(row.id), policy, dependents);
  }
  return dependents;
}

const nodeIdOf = (row: Justification): string | undefined => {
  const id = kind(row) === "node" ? body(row)["id"] : undefined;
  return typeof id === "string" ? id : undefined;
};

async function dependentCardGaps(state: ProofState, id: string, policy: NodeWritePolicy): Promise<WriteGap[]> {
  const value = await node(state, id);
  const rules = value && isNodePublished(value, policy) ? policy(value) : undefined;
  return rules?.requiredRelations.length ? relationGaps(state, id, rules, policy, new Set()) : [];
}

/** Ensures unlinking a required relation or unpublishing a required target never leaves a published card orphaned. */
export async function validateDependentCards(
  tx: GraphTransaction,
  rows: readonly Justification[],
  priorMap: ReadonlyMap<string, Justification>,
  policy?: NodeWritePolicy,
): Promise<WriteGap[]> {
  if (!policy || !rows.length || !tx.liveEdges) return [];
  const state: ProofState = { tx, rows: new Map(rows.map((row) => [row.id, row])), at: Date.now() };
  const touchedNodes = new Set(rows.map(nodeIdOf).filter((id): id is string => Boolean(id)));
  const gaps: WriteGap[] = [];
  for (const id of await collectDependentIds(state, rows, priorMap, policy)) {
    if (!touchedNodes.has(id)) gaps.push(...(await dependentCardGaps(state, id, policy)));
  }
  return gaps;
}

export function needsEvidence(scope: Scope, row: Justification) {
  const value = body(row);
  if (isAutomationScope(scope)) return !isTrustedDeterministicImport(scope, value);
  return value["fillMode"] === "agent" || (isStatement(value) && value["authorKind"] === "agent");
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

async function verifyGroundEdge(
  state: ProofState,
  row: Justification,
  statementId: unknown,
  allowHumanExternal: boolean,
  allowQuote = allowHumanExternal,
): Promise<GroundBinding | undefined> {
  const edge = body(row);
  if (!grounds(edge) || edge["fromId"] !== statementId || !live(row, state.at)) return undefined;
  const sourceRow = await nodeRow(state, edge["toId"]);
  if (!sourceRow) return undefined;
  const verified = await verifyGroundSource(sourceRow, edge["evidence"], allowHumanExternal, allowQuote);
  return verified ? { sourceId: edge["toId"] as string, ...verified } : undefined;
}

async function verifyGroundSource(sourceRow: Justification, raw: unknown, approval: boolean, quote: boolean) {
  if (quote && raw === "quote") return quoteBinding(sourceRow, raw);
  return approval ? verifySourceForApproval(sourceRow, object(raw)) : verifySourceRow(sourceRow, object(raw));
}

export type ExpectedSourceBinding = Readonly<{
  sourceId: string;
  sourceLocator: string;
  sourceDigest: string;
}>;

export async function verifiedGroundBinding(
  tx: GraphTransaction,
  rows: readonly Justification[],
  statementId: string,
  at: number,
  allowHumanExternal = false,
  expected?: ExpectedSourceBinding,
): Promise<GroundBinding | undefined> {
  const state: ProofState = { tx, rows: new Map(rows.map((r) => [r.id, r])), at };
  for (const row of await proofEdges(state, statementId)) {
    const binding = await verifyGroundEdge(state, row, statementId, allowHumanExternal);
    if (!binding) continue;
    if (!expected || bindingMatchesApproval(binding, expected)) return binding;
  }
  return undefined;
}

export async function verifiedGroundDigest(
  tx: GraphTransaction,
  rows: readonly Justification[],
  statementId: string,
  at: number,
): Promise<string | undefined> {
  return (await verifiedGroundBinding(tx, rows, statementId, at))?.sourceDigest;
}

const grounds = (value: Row) => value["relationType"] === "grounded-in" && value["active"] === true;
async function proofEdges(state: ProofState, id: string) {
  const existing = await state.tx.liveEdges?.(id, new Date(state.at).toISOString());
  const edges = new Map(existing?.map((row) => [row.id, row]));
  for (const row of state.rows.values()) edges.set(row.id, row);
  return edges.values();
}

const exactNonBlank = (value: unknown, expected: string): boolean => nonBlank(value) && value === expected;
const digestMatches = (saved: unknown, expected: string): boolean =>
  isHex64(saved) && saved.toLowerCase() === expected.toLowerCase();

function approvalMatchesFragment(approval: Row, fragCtx?: FragmentContext): boolean {
  if (!fragCtx) return true;
  return (
    digestMatches(approval["fragmentDigest"], fragCtx.digest) &&
    exactNonBlank(approval["entityId"], fragCtx.entityId) &&
    exactNonBlank(approval["fragmentField"], fragCtx.field) &&
    exactNonBlank(approval["fragmentId"], fragCtx.id)
  );
}

type ApprovalSource = Readonly<{ sourceId: string; sourceLocator: string; sourceDigest: string }>;

function readApprovalSource(approval: Row): ApprovalSource | undefined {
  const [sourceId, sourceLocator, sourceDigest] = [
    approval["sourceId"],
    approval["sourceLocator"],
    approval["sourceDigest"],
  ];
  if (!nonBlank(sourceId) || !nonBlank(sourceLocator) || !isHex64(sourceDigest)) return undefined;
  return { sourceId, sourceLocator, sourceDigest: sourceDigest.toLowerCase() };
}

async function approvalVersionAndTextOk(approval: Row, statement: Row): Promise<boolean> {
  if (typeof statement["version"] !== "number" || approval["version"] !== statement["version"]) return false;
  const savedTextDigest = approval["textDigest"];
  return (
    isHex64(savedTextDigest) && savedTextDigest.toLowerCase() === (await fragmentTextDigest(decisionText(statement)))
  );
}

function bindingMatchesApproval(binding: GroundBinding | undefined, expected: ApprovalSource): boolean {
  return Boolean(
    binding &&
    binding.sourceId === expected.sourceId &&
    binding.sourceLocator === expected.sourceLocator &&
    binding.sourceDigest.toLowerCase() === expected.sourceDigest,
  );
}

async function allRefsPublished(state: ProofState, statement: Row, policy?: NodeWritePolicy): Promise<boolean> {
  const refs = parseFragmentRefs(statement["fragmentRefs"]);
  if (!refs) return false;
  for (const ref of refs) {
    const target = await node(state, ref.targetId);
    if (!target || !isNodePublished(target, policy)) return false;
  }
  return true;
}

async function approvedStatementValid(
  state: ProofState,
  id: string,
  stmtRow: Justification,
  statement: Row,
  fragCtx?: FragmentContext,
  policy?: NodeWritePolicy,
  allowQuote = false,
): Promise<boolean> {
  const approval = object(object(stmtRow.fact)["ownerApproval"]);
  const expected = readApprovalSource(approval);
  if (!expected || !(await approvalVersionAndTextOk(approval, statement))) return false;
  if (!approvalMatchesFragment(approval, fragCtx) || !(await allRefsPublished(state, statement, policy))) return false;
  return hasApprovedSource(state, id, expected, Boolean(fragCtx) || allowQuote);
}

async function hasApprovedSource(state: ProofState, id: string, expected: ApprovalSource, allowQuote: boolean) {
  for (const row of await proofEdges(state, id)) {
    const binding = await verifyGroundEdge(state, row, id, true, allowQuote);
    if (bindingMatchesApproval(binding, expected)) return true;
  }
  return false;
}

const isInactiveStatement = (statement: Row): boolean =>
  statement["acceptance"] === "rejected" ||
  statement["acceptance"] === "needs-review" ||
  statement["freshness"] === "stale";

async function anyVerifiedGround(state: ProofState, id: string, allowQuote = false): Promise<boolean> {
  for (const row of await proofEdges(state, id)) {
    if (await verifyGroundEdge(state, row, id, false, allowQuote)) return true;
  }
  return false;
}

async function grounded(
  state: ProofState,
  id: unknown,
  fragCtx?: FragmentContext,
  policy?: NodeWritePolicy,
  allowQuote = false,
) {
  if (typeof id !== "string") return false;
  const stmtRow = await nodeRow(state, id);
  if (!stmtRow) return false;
  const statement = body(stmtRow);
  if (isInactiveStatement(statement)) return false;
  if (!isStatement(statement)) return Boolean(await verifyDecisionSource(stmtRow));
  return statement["acceptance"] === "accepted"
    ? approvedStatementValid(state, id, stmtRow, statement, fragCtx, policy, allowQuote)
    : anyVerifiedGround(state, id, allowQuote && isAgentProposal(statement));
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

// A quote can ground a requirement without making the reported words owner-approved.
const allowsReportedQuote = (value: Row | undefined) =>
  value?.["entityType"] === "requirement" && (value["status"] === "draft" || value["status"] === "active");

const isAgentProposal = (statement: Row) =>
  statement["authorKind"] === "agent" && statement["acceptance"] === "proposed";
async function storedGroundEdge(state: ProofState, row: Justification, from: unknown) {
  const statement = await node(state, from);
  return Boolean(
    statement &&
    isStatement(statement) &&
    (await verifyGroundEdge(state, row, from, false, isAgentProposal(statement))),
  );
}
const linksRequirementInterpretation = async (state: ProofState, value: Row) =>
  value["relationType"] === "has-statement" &&
  value["evidence"] === value["toId"] &&
  allowsReportedQuote(await node(state, value["fromId"]));

async function backed(state: ProofState, row: Justification) {
  const value = body(row);
  const statementId = value["evidence"];
  if (kind(row) !== "edge") return grounded(state, statementId, undefined, undefined, allowsReportedQuote(value));
  if (grounds(value)) return storedGroundEdge(state, row, value["fromId"]);
  if (await linksRequirementInterpretation(state, value))
    return grounded(state, statementId, undefined, undefined, true);
  return (
    (await grounded(state, statementId)) &&
    (await confirmed(state, value["fromId"])) &&
    (await confirmed(state, value["toId"]))
  );
}

function pendingStatement(row: Justification, value: Row) {
  return kind(row) === "node" && isStatement(value);
}

const handledByBlockPolicy = (row: Justification, value: Row, policy?: NodeWritePolicy) =>
  kind(row) === "node" && Boolean(policy?.(value)?.groundingBlocks?.length);

const isValidPendingProposal = (row: Justification, value: Row, id: unknown): id is string =>
  typeof id === "string" && row.id === `node:${id}` && value["acceptance"] === "proposed";

const matchesApprovalBinding = (row: Justification, value: Row): boolean => {
  const approval = object(object(row.fact)["ownerApproval"]);
  return (
    typeof value["version"] === "number" &&
    approval["version"] === value["version"] &&
    nonBlank(approval["sourceLocator"]) &&
    isHex64(approval["sourceDigest"])
  );
};

const isOwnerApprovedStatement = (scope: Scope, row: Justification, value: Row, id: unknown): id is string =>
  authorizedOwner(scope) &&
  isStatement(value) &&
  typeof id === "string" &&
  row.id === `node:${id}` &&
  value["acceptance"] === "accepted" &&
  matchesApprovalBinding(row, value);

function isInternalSystemScope(scope: Scope) {
  const audit = scope.audit;
  return (
    audit?.via === "system" &&
    audit.actor.kind === "system" &&
    !audit.issuedBy &&
    !audit.runId &&
    !audit.effectivePrincipal.scope.allowedOperations
  );
}

const isSystemConfiguration = (scope: Scope, row: Justification, value: Row, policy?: NodeWritePolicy) =>
  isInternalSystemScope(scope) && kindOf(row) === "node" && policy?.(value)?.systemConfig === true;

const isExemptRow = (scope: Scope, row: Justification, value: Row, policy?: NodeWritePolicy) =>
  !needsEvidence(scope, row) ||
  isSystemConfiguration(scope, row, value, policy) ||
  Boolean(row.revokedAt) ||
  value["active"] === false ||
  handledByBlockPolicy(row, value, policy);

async function acceptRow(
  state: ProofState,
  scope: Scope,
  row: Justification,
  pending: string[],
  policy?: NodeWritePolicy,
) {
  const value = body(row);
  if (kind(row) === "node" && value["entityType"] === "quote") return true;
  if (isExemptRow(scope, row, value, policy)) return true;
  if (!pendingStatement(row, value)) return backed(state, row);
  const id = value["id"];
  if (!isValidPendingProposal(row, value, id) && !isOwnerApprovedStatement(scope, row, value, id)) return false;
  pending.push(id);
  return true;
}

/** Dependencies must already exist in the transaction or precede their consumer in this batch. */
export async function validateEvidence(
  tx: GraphTransaction,
  scope: Scope,
  rows: readonly Justification[],
  deferredStatements: boolean,
  policy?: NodeWritePolicy,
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
    if (!(await acceptRow(state, scope, row, pending, policy))) {
      gaps.push(gap(row.id));
      continue;
    }
    state.rows.set(row.id, row);
  }
  if (!deferredStatements) {
    for (const id of pending) if (!(await grounded(state, id, undefined, undefined, true))) gaps.push(gap(id));
  }
  return gaps;
}
