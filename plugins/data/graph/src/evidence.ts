import type { GraphTransaction, GraphValue, Justification, Scope, WriteGap } from "@madarch/contract-graph";
import {
  authorizedOwner,
  bodyOf,
  decisionText,
  extractDeclaredFragments,
  fragmentDigestMatches,
  fragmentDigestWithRefs,
  fragmentTextDigest,
  hasSurfaceOccurrence,
  graphArray,
  isGraphArray,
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
      registeredKind?: string | undefined;
      structuralGrounding?: boolean;
      generatedOwner?: Readonly<{ relationType: string; side: "from" | "to"; target: string }> | undefined;
      generatedRequired?: Readonly<Record<string, { target: string | readonly string[] }>> | undefined;
      strictAutomationDraft?: boolean;
      supportsNeedsReview?: boolean;
      reviewStatusField?: string;
      fragmentField?: string | undefined;
      referenceFields: readonly string[];
      requiredReferenceFields?: readonly string[];
      allowedReferenceTargets?: Readonly<Record<string, readonly string[]>>;
      registeredTarget: (type: string) => boolean;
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

// Undefined means absent; null means the item supplied an invalid targetRef.
type TargetRef = string | null | undefined;
type FragmentStep = string | null | undefined;

function readFieldItems<T>(value: GraphValue | undefined, project: (item: Row) => T): readonly T[] | undefined {
  if (value == null) return [];
  try {
    const data = typeof value === "string" ? graphArray.parse(JSON.parse(value) as unknown) : value;
    return isGraphArray(data) ? Array.from(data, (item) => project(object(item))) : undefined;
  } catch {
    return undefined;
  }
}

function targetRefOf(item: Row): TargetRef {
  const ref = item["targetRef"];
  if (ref === undefined) return undefined;
  return typeof ref === "string" && ref.trim() ? ref : null;
}

function fragmentStepOf(item: Row, key = "id", missing?: null): FragmentStep {
  const step = item[key];
  if (step === undefined) return missing;
  return step === null || typeof step === "string" ? step : undefined;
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
  const type = target?.["entityType"];
  if (typeof type !== "string" || !rules.registeredTarget(type))
    return invalidReference(id, path, allowedTargetFix(allowed));
  if (allowed && !allowed.includes(type))
    return invalidReference(
      id,
      path,
      `Entity type "${type}" is not allowed for ${field}. ${allowedTargetFix(allowed)}`,
    );
  return undefined;
}

async function itemTargetGap(
  state: ProofState,
  id: string,
  field: string,
  index: number,
  ref: TargetRef,
  rules: Rules,
): Promise<WriteGap | undefined> {
  const path = `${field}[${String(index)}].targetRef`;
  const allowed = rules.allowedReferenceTargets?.[field];
  if (ref === undefined)
    return rules.requiredReferenceFields?.includes(field)
      ? invalidReference(id, path, `Provide targetRef. ${allowedTargetFix(allowed)}`)
      : undefined;
  if (ref === null) return invalidReference(id, path, `Provide a nonblank targetRef. ${allowedTargetFix(allowed)}`);
  return targetTypeGap(id, field, path, await node(state, ref), rules);
}

async function fieldGaps(state: ProofState, id: string, field: string, items: readonly TargetRef[], rules: Rules) {
  const gaps: WriteGap[] = [];
  for (const [index, item] of items.entries()) {
    const gap = await itemTargetGap(state, id, field, index, item, rules);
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

function matchingTargetKind(value: Row, rule: Rules["requiredRelations"][number], policy?: NodeWritePolicy) {
  const kind = value["entityType"];
  if (typeof kind !== "string" || !rule.targets.includes(kind)) return undefined;
  return !rule.requirePublished || isNodePublished(value, policy) ? kind : undefined;
}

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
  kind: string,
  contexts: Rules["requiredRelations"][number]["targetContext"],
) {
  if (!contexts || !Object.hasOwn(contexts, kind)) return true;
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
    if (!value) continue;
    const kind = matchingTargetKind(value, rule, policy);
    if (kind !== undefined && (await matchesTargetContext(state, to, kind, rule.targetContext))) found.set(to, value);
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
  const steps = new Set<string | null>();
  for (const edge of await proofEdges(state, id)) {
    const target = relationTarget(state, edge, id, "has-statement");
    if (!target || !(await grounded(state, target))) continue;
    const statement = await node(state, target);
    if (!statement || !freshFragment(statement, field)) continue;
    const step = fragmentStepOf(statement, "fragmentStepId", null);
    if (step !== undefined) steps.add(step);
  }
  return steps;
}

function fragmentFix(id: string, field: string, step: FragmentStep): string {
  const target = typeof step === "string" ? `${field} step ${step}` : field;
  return `Read the current version and fragment digests for ${id}, then use graph.write to bind a source-grounded statement to ${target}.`;
}

async function fragmentGaps(state: ProofState, id: string, field: string, value: Row): Promise<WriteGap[]> {
  const verified = await verifiedFragmentSteps(state, id, field);
  const items = readFieldItems(value[field], fragmentStepOf) ?? [];
  const steps = items.length ? items : [null];
  return steps
    .filter((step) => step === undefined || !verified.has(step))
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

const canReadTargetType = (scope: Scope, target: Row, policy?: NodeWritePolicy): boolean => {
  const allowed = scope.audit?.effectivePrincipal.scope.types;
  if (!allowed || allowed.includes("*")) return true;
  return [readNodeId(target, "entityType"), policy?.(target)?.registeredKind].some(
    (type) => type !== undefined && allowed.includes(type),
  );
};

const refTargetOk = (scope: Scope, target: Row | undefined, policy?: NodeWritePolicy): boolean =>
  Boolean(target && canReadTargetType(scope, target, policy) && isNodePublished(target, policy));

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
    isAcceptedBinding(await assessStatementBinding(state, stmt["id"], fragCtx, policy, true));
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
    if (isExemptGrounding(scope, value, rules)) return [];
    return canDeferNode(deferred, value, rules)
      ? []
      : declaredBlockGaps(state, scope, id, value, rules.groundingBlocks, policy);
  }
  return rules.fragmentField ? fragmentGaps(state, id, rules.fragmentField, value) : [];
}

const isExemptGrounding = (scope: Scope, value: Row, rules: Rules): boolean =>
  isTrustedDeterministicImport(scope, value) || (isInternalSystemScope(scope) && rules.systemConfig === true);

function requiresGroundingCheck(scope: Scope, value: Row, rules: Rules): boolean {
  if (rules.published ?? value["status"] === "active") return true;
  if (value["fillMode"] === "agent") return true;
  return Boolean(rules.strictAutomationDraft && isAutomationScope(scope));
}

async function prerequisiteGaps(state: ProofState, scope: Scope, id: string, rules: Rules, policy: NodeWritePolicy) {
  const gaps = await relationGaps(state, id, rules, policy, new Set());
  if (rules.published && rules.groundingBlocks?.length && isAutomationScope(scope))
    gaps.push(...(await publishedGeneratedLinkGaps(state, id, rules)));
  return gaps;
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
    const items = readFieldItems(value[field], targetRefOf);
    if (items) gaps.push(...(await fieldGaps(state, id, field, items, rules)));
    else gaps.push(invalidReference(id, field, "Supply a valid array of diagram entries."));
  }
  gaps.push(...(await nodeGroundingGaps(state, scope, id, value, rules, deferred, policy)));
  if (!canDeferNode(deferred, value, rules)) gaps.push(...(await prerequisiteGaps(state, scope, id, rules, policy)));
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

function readNodeId(value: Row, field: string): string | undefined {
  const id = value[field];
  return typeof id === "string" && id ? id : undefined;
}

async function nodeRow({ tx, rows, at }: ProofState, id: string | undefined) {
  if (!id) return undefined;
  const key = `node:${id}`;
  const row = rows.get(key) ?? (await tx.getByIds([key]))[0];
  return row && kind(row) === "node" && live(row, at) && body(row)["id"] === id ? row : undefined;
}

async function node(state: ProofState, id: string | undefined) {
  const row = await nodeRow(state, id);
  return row ? body(row) : undefined;
}

async function verifyGroundEdge(
  state: ProofState,
  row: Justification,
  statementId: string,
  allowHumanExternal: boolean,
  allowQuote = allowHumanExternal,
): Promise<GroundBinding | undefined> {
  const edge = body(row);
  if (!grounds(edge) || edge["fromId"] !== statementId || !live(row, state.at)) return undefined;
  const sourceId = readNodeId(edge, "toId");
  if (sourceId === undefined) return undefined;
  const sourceRow = await nodeRow(state, sourceId);
  if (!sourceRow) return undefined;
  const evidence = readGroundEvidence(edge, allowQuote);
  const verified = await verifyGroundSource(sourceRow, evidence, allowHumanExternal);
  return verified ? { sourceId, ...verified } : undefined;
}

function readGroundEvidence(edge: Row, allowQuote: boolean): Row | "quote" {
  const raw = edge["evidence"];
  return allowQuote && raw === "quote" ? raw : object(raw);
}

async function verifyGroundSource(sourceRow: Justification, evidence: Row | "quote", approval: boolean) {
  if (evidence === "quote") return quoteBinding(sourceRow);
  return approval ? verifySourceForApproval(sourceRow, evidence) : verifySourceRow(sourceRow, evidence);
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

function approvalMatchesFragment(approval: Row, fragCtx?: FragmentContext): boolean {
  if (!fragCtx) return true;
  const digest = approval["fragmentDigest"];
  if (!isHex64(digest) || digest.toLowerCase() !== fragCtx.digest.toLowerCase()) return false;
  const fields = [
    [approval["entityId"], fragCtx.entityId],
    [approval["fragmentField"], fragCtx.field],
    [approval["fragmentId"], fragCtx.id],
  ] as const;
  return fields.every(([saved, expected]) => saved === expected && nonBlank(expected));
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

export type StatementBindingAssessment = "reported-quote" | "verified-citation" | "owner-approved" | "invalid";

const isAcceptedBinding = (assessment: StatementBindingAssessment): boolean => assessment !== "invalid";

async function verifiedGroundKind(
  state: ProofState,
  id: string,
  allowQuote = false,
): Promise<"verified-citation" | "reported-quote" | "invalid"> {
  let sawQuote = false;
  for (const row of await proofEdges(state, id)) {
    const binding = await verifyGroundEdge(state, row, id, false, allowQuote);
    if (!binding) continue;
    if (binding.kind !== "quote") return "verified-citation";
    sawQuote = true;
  }
  return sawQuote ? "reported-quote" : "invalid";
}

async function assessLoadedStatement(
  state: ProofState,
  id: string,
  stmtRow: Justification,
  fragCtx?: FragmentContext,
  policy?: NodeWritePolicy,
  allowQuote = false,
): Promise<StatementBindingAssessment> {
  const statement = body(stmtRow);
  if (isInactiveStatement(statement)) return "invalid";
  if (!isStatement(statement)) return (await verifyDecisionSource(stmtRow)) ? "verified-citation" : "invalid";
  if (statement["acceptance"] === "accepted") {
    const ok = await approvedStatementValid(state, id, stmtRow, statement, fragCtx, policy, allowQuote);
    return ok ? "owner-approved" : "invalid";
  }
  return verifiedGroundKind(state, id, allowQuote && isAgentProposal(statement));
}

async function assessStatementBinding(
  state: ProofState,
  id: string | undefined,
  fragCtx?: FragmentContext,
  policy?: NodeWritePolicy,
  allowQuote = false,
): Promise<StatementBindingAssessment> {
  const stmtRow = id === undefined ? undefined : await nodeRow(state, id);
  if (id === undefined || !stmtRow) return "invalid";
  return assessLoadedStatement(state, id, stmtRow, fragCtx, policy, allowQuote);
}

async function grounded(
  state: ProofState,
  id: string | undefined,
  fragCtx?: FragmentContext,
  policy?: NodeWritePolicy,
  allowQuote = false,
) {
  return isAcceptedBinding(await assessStatementBinding(state, id, fragCtx, policy, allowQuote));
}

const ownerNode = (row: Justification, value: Row) =>
  !isStatement(value) &&
  value["fillMode"] !== "agent" &&
  value["authorKind"] !== "agent" &&
  (object(row.fact)["ownerCreated"] === true || value["createdBy"] === "local");

async function confirmed(state: ProofState, id: string | undefined) {
  const row = await nodeRow(state, id);
  if (!row) return false;
  const value = body(row);
  const evidence = object(value["evidence"]);
  if (value["fillMode"] === "deterministic") return validSourceEvidence(evidence);
  if (ownerNode(row, value)) return true;
  return grounded(state, isStatement(value) ? id : readNodeId(value, "evidence"));
}

const isAgentProposal = (statement: Row) =>
  statement["authorKind"] === "agent" && statement["acceptance"] === "proposed";
async function storedGroundEdge(state: ProofState, row: Justification, from: string | undefined) {
  if (from === undefined) return false;
  const statement = await node(state, from);
  return Boolean(
    statement &&
    isStatement(statement) &&
    (await verifyGroundEdge(state, row, from, false, isAgentProposal(statement))),
  );
}
// Subject cards and their exact has-statement edge share the same binding assessment.
const linksSubjectStatement = async (state: ProofState, value: Row) =>
  value["relationType"] === "has-statement" &&
  value["evidence"] === value["toId"] &&
  Boolean(await node(state, readNodeId(value, "fromId")));

async function backed(state: ProofState, row: Justification) {
  const value = body(row);
  const statementId = readNodeId(value, "evidence");
  if (kind(row) !== "edge")
    return isAcceptedBinding(await assessStatementBinding(state, statementId, undefined, undefined, true));
  if (grounds(value)) return storedGroundEdge(state, row, readNodeId(value, "fromId"));
  if (await linksSubjectStatement(state, value))
    return isAcceptedBinding(await assessStatementBinding(state, statementId, undefined, undefined, true));
  return (
    (await grounded(state, statementId)) &&
    (await confirmed(state, readNodeId(value, "fromId"))) &&
    (await confirmed(state, readNodeId(value, "toId")))
  );
}

function pendingStatement(row: Justification, value: Row) {
  return kind(row) === "node" && isStatement(value);
}

function structuralEvidence(value: Row, rules?: Rules) {
  const evidence = object(value["evidence"]);
  return rules?.structuralGrounding && evidence["kind"] === "structural" ? evidence : undefined;
}

async function verifiedStructure(state: ProofState, scope: Scope, evidence: Row, policy?: NodeWritePolicy) {
  const source = await nodeRow(state, readNodeId(evidence, "id"));
  if (!source || !canReadTargetType(scope, body(source), policy)) return false;
  return (await verifySourceRow(source, evidence))?.kind === "file";
}

function requiredSelection(rules: Rules, relation: string) {
  const required = rules.generatedRequired;
  if (!required || !Object.hasOwn(required, relation)) return;
  const target = required[relation]?.target;
  if (target) return { field: `requiredRelations/${relation}`, types: typeof target === "string" ? [target] : target };
  return undefined;
}

type Side = "from" | "to";
function generatedSelection(rules: Rules, relation: string, side: Side) {
  const owner = rules.generatedOwner;
  if (owner?.side === side && owner.relationType === relation) return { field: "ownerId", types: [owner.target] };
  return side === "from" ? requiredSelection(rules, relation) : undefined;
}

function selectionForSubject(id: string, edge: Row, rules: Rules) {
  const relation = edge["relationType"];
  if (typeof relation !== "string") return;
  if (edge["fromId"] === id) return generatedSelection(rules, relation, "from");
  return edge["toId"] === id ? generatedSelection(rules, relation, "to") : undefined;
}

async function publishedGeneratedLinkGaps(state: ProofState, id: string, rules: Rules) {
  const gaps: WriteGap[] = [];
  for (const row of await proofEdges(state, id)) {
    if (!visibleEdge(state, row)) continue;
    const edge = body(row);
    const evidence = readNodeId(edge, "evidence");
    const selection = selectionForSubject(id, edge, rules);
    if (!selection || !evidence) continue;
    const assessment = await assessStatementBinding(state, evidence, undefined, undefined, true);
    if (assessment !== "reported-quote" && assessment !== "invalid") continue;
    gaps.push({
      code: "unverified_evidence",
      entityId: id,
      field: `/${selection.field}`,
      fix: "Verify the generated link's source before publishing.",
    });
  }
  return gaps;
}

function writtenSubject(state: ProofState, id: string, policy?: NodeWritePolicy) {
  // The subject and its generated edges are emitted in the same entity change set.
  const row = state.rows.get(`node:${id}`);
  if (!row || kind(row) !== "node" || !live(row, state.at)) return;
  const value = body(row);
  const rules = policy?.(value);
  return rules && { value, rules };
}

function generatedSubjectAt(state: ProofState, edge: Row, side: Side, relation: string, policy?: NodeWritePolicy) {
  const id = readNodeId(edge, `${side}Id`);
  const targetId = readNodeId(edge, side === "from" ? "toId" : "fromId");
  if (!id || !targetId) return;
  const subject = writtenSubject(state, id, policy);
  if (!subject) return;
  const selection = generatedSelection(subject.rules, relation, side);
  return selection && { id, targetId, ...subject, ...selection };
}

function generatedSubject(state: ProofState, edge: Row, policy?: NodeWritePolicy) {
  const relation = edge["relationType"];
  if (typeof relation !== "string") return;
  return (
    generatedSubjectAt(state, edge, "from", relation, policy) ?? generatedSubjectAt(state, edge, "to", relation, policy)
  );
}

type GeneratedSubject = NonNullable<ReturnType<typeof generatedSubject>>;

function sameStructuralEvidence(proof: Row, candidate: Row) {
  return ["kind", "id", "source", "path", "commitSha", "lineStart", "lineEnd", "digest"].every(
    (field) => proof[field] === candidate[field],
  );
}

async function draftFragmentSupportsEdge(
  state: ProofState,
  scope: Scope,
  subject: GeneratedSubject,
  evidence: string,
  policy?: NodeWritePolicy,
) {
  const statement = await node(state, evidence);
  if (!statement || !freshLinkedStatement(statement)) return false;
  for (const fragment of extractDeclaredFragments(subject.value, subject.rules.groundingBlocks ?? [])) {
    if (
      stmtMatchesFrag(statement, fragment) &&
      (await evaluateMatchedStatement(state, scope, subject.id, fragment, statement, policy)).ok
    )
      return true;
  }
  return false;
}

async function hasGeneratedProof(
  state: ProofState,
  scope: Scope,
  row: Justification,
  subject: GeneratedSubject,
  policy?: NodeWritePolicy,
) {
  const edge = body(row);
  const structure = structuralEvidence(subject.value, subject.rules);
  if (structure && sameStructuralEvidence(structure, object(edge["evidence"]))) return true;
  const evidence = readNodeId(edge, "evidence");
  if (
    !subject.rules.published &&
    evidence &&
    evidence === subject.value["evidence"] &&
    (await draftFragmentSupportsEdge(state, scope, subject, evidence, policy))
  )
    return true;
  return backed(state, row);
}

function visibleGeneratedTarget(
  scope: Scope,
  target: Row | undefined,
  subject: GeneratedSubject,
  policy?: NodeWritePolicy,
) {
  const type = target?.["entityType"];
  return (
    target &&
    typeof type === "string" &&
    subject.types.includes(type) &&
    canReadTargetType(scope, target, policy) &&
    (!subject.rules.published || isNodePublished(target, policy))
  );
}

async function generatedEdgeGap(
  state: ProofState,
  scope: Scope,
  row: Justification,
  subject: GeneratedSubject,
  policy?: NodeWritePolicy,
): Promise<WriteGap | undefined> {
  const target = await node(state, subject.targetId);
  const field = `/${subject.field}`;
  if (!visibleGeneratedTarget(scope, target, subject, policy)) {
    return {
      code: "invalid_target_ref",
      field,
      entityId: row.id,
      fix: `Select a visible ${subject.rules.published ? "published " : ""}${subject.types.join(" or ")} target.`,
    };
  }
  if (await hasGeneratedProof(state, scope, row, subject, policy)) return;
  return {
    code: "unverified_evidence",
    field,
    entityId: row.id,
    fix: "Supply source-backed evidence for the generated link. Published objects require verified link evidence.",
  };
}

const handledByBlockPolicy = (row: Justification, value: Row, policy?: NodeWritePolicy) =>
  kind(row) === "node" && Boolean(policy?.(value)?.groundingBlocks?.length);

const matchesApprovalBinding = (row: Justification, value: Row): boolean => {
  const approval = object(object(row.fact)["ownerApproval"]);
  return (
    typeof value["version"] === "number" &&
    approval["version"] === value["version"] &&
    nonBlank(approval["sourceLocator"]) &&
    isHex64(approval["sourceDigest"])
  );
};

const isOwnerApprovedStatement = (scope: Scope, row: Justification, value: Row): boolean =>
  authorizedOwner(scope) && value["acceptance"] === "accepted" && matchesApprovalBinding(row, value);

function pendingStatementId(scope: Scope, row: Justification, value: Row): string | undefined {
  const id = value["id"];
  if (typeof id !== "string" || row.id !== `node:${id}`) return undefined;
  return value["acceptance"] === "proposed" || isOwnerApprovedStatement(scope, row, value) ? id : undefined;
}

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

async function acceptRow(state: ProofState, scope: Scope, row: Justification, pending: string[]) {
  const value = body(row);
  if (kind(row) === "node" && value["entityType"] === "quote") return true;
  if (!pendingStatement(row, value)) return backed(state, row);
  const id = pendingStatementId(scope, row, value);
  if (id === undefined) return false;
  pending.push(id);
  return true;
}

const evidenceGap = (entityId: string): WriteGap => ({
  code: "unverified_evidence",
  entityId,
  fix: "Use graph.write to attach an existing verified statement or create grounded evidence and write the entity in one batch.",
});

async function structuralGap(
  state: ProofState,
  scope: Scope,
  row: Justification,
  evidence: Row,
  policy?: NodeWritePolicy,
): Promise<WriteGap | undefined> {
  if (await verifiedStructure(state, scope, evidence, policy)) return;
  return {
    ...evidenceGap(row.id),
    field: "/evidence",
    fix: "Select a visible source and supply a verified excerpt for the structure.",
  };
}

function writtenGeneratedEdge(state: ProofState, row: Justification, policy?: NodeWritePolicy) {
  const value = body(row);
  if (kind(row) === "edge" && value["active"] === true) return generatedSubject(state, value, policy);
  return undefined;
}

async function rowEvidenceGap(
  state: ProofState,
  scope: Scope,
  row: Justification,
  pending: string[],
  deferred: boolean,
  policy?: NodeWritePolicy,
): Promise<WriteGap | undefined> {
  const value = body(row);
  if (isExemptRow(scope, row, value, policy)) return;
  if (kind(row) === "node") {
    const proof = structuralEvidence(value, policy?.(value));
    if (proof) return structuralGap(state, scope, row, proof, policy);
  }
  const subject = deferred ? writtenGeneratedEdge(state, row, policy) : undefined;
  if (subject) return generatedEdgeGap(state, scope, row, subject, policy);
  return (await acceptRow(state, scope, row, pending)) ? undefined : evidenceGap(row.id);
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
  if (!rows.some((row) => needsEvidence(scope, row))) return gaps;
  const state: ProofState = { tx, rows: new Map(), at: Date.now() };
  const pending: string[] = [];
  for (const row of rows) {
    const gap = await rowEvidenceGap(state, scope, row, pending, deferredStatements, policy);
    if (gap) gaps.push(gap);
    else state.rows.set(row.id, row);
  }
  if (!deferredStatements) {
    for (const id of pending) if (!(await grounded(state, id, undefined, undefined, true))) gaps.push(evidenceGap(id));
  }
  return gaps;
}
