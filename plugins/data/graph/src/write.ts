import type * as G from "@madarch/contract-graph";
import type { GraphTransaction as Tx, Justification as J } from "@madarch/contract-graph";
import {
  authorizedOwner,
  markCoverageGaps,
  needsEvidence,
  validateDependentCards,
  validateEvidence,
  validateReferences,
  verifiedGroundBinding,
  type NodeWritePolicy,
} from "./evidence.ts";
import {
  collectGroundingInvalidations,
  decisionSourceLocator,
  decisionText,
  extractDeclaredFragments,
  fragmentDigestWithRefs,
  fragmentTextDigest,
  parseFragmentRefs,
  syncFragmentRefAboutEdges,
  validateAboutEdgeLocks,
  isHex64,
  nonBlank,
  statementMatchesFragment,
} from "./grounding.ts";
import { isVisible, orderedIntent, place } from "./placement.ts";
export type Fact = { kind?: unknown; value?: Record<string, unknown> } | null;
type Cond = NonNullable<Parameters<G.Graph["apply"]>[4]>;
type Over = Extract<Cond, { overlay: unknown }>;
type Guard = Exclude<Cond, { ordered: G.OrderedEdge } | Over>;
type Rec = Record<string, unknown>;
type Ov = { entityId: string; locale: string; revision: number; sourceVersion: number; fields: Rec };
type Action = G.SupportChange | (J & { action: "upsert" });
type EdgePolicy = ((type: unknown, from: unknown, to: unknown, scope: G.Scope) => boolean) & {
  readonly acyclicGroup?: (type: unknown) => string | undefined;
};
const bad = (msg: string) => Object.assign(new Error(msg), { outcome: "rolled_back" as const });
const EPOCH = "1970-01-01T00:00:00.000Z";
const text = (x: unknown): x is string => typeof x === "string" && Boolean(x);
const obj = (x: unknown): Rec => (x && typeof x === "object" && !Array.isArray(x) ? (x as Rec) : {});
const date = (x: unknown): x is string => text(x) && Number.isFinite(Date.parse(x));
function canonical(v: unknown): string {
  if (!v || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map((x) => canonical(x ?? null)).join(",")}]`;
  const es = Object.entries(obj(v)).filter(([, x]) => x !== undefined);
  es.sort(([a], [b]) => (a < b ? -1 : 1));
  return `{${es.map(([k, x]) => `${JSON.stringify(k)}:${canonical(x)}`).join(",")}}`;
}
const keys = (v: object, ks: string[]) => Object.keys(v).length === ks.length && ks.every((k) => Object.hasOwn(v, k));
const rev = (a: unknown, v: Rec) => a === "revoke" && date(v.revokedAt) && keys(v, ["id", "revokedAt"]);
const sup = (a: unknown, v: Rec) => a === "support" && date(v.validFrom) && keys(v, ["id", "fact", "validFrom"]);
const upsert = (id: string, fact: unknown) => ({ action: "upsert" as const, id, fact, validFrom: EPOCH });
function parse({ kind: a, value }: G.Change): Action {
  const v = obj(value);
  if (!text(v.id) || /^overlay:/.test(v.id) || obj(v.fact)["kind"] === "overlay") throw bad("Invalid justification");
  if (a === "node" || a === "edge") return upsert(`${a}:${v.id}`, { kind: a, value });
  if (rev(a, v)) return { action: "revoke", id: v.id, revokedAt: v.revokedAt as string };
  if (sup(a, v)) return { action: "support", id: v.id, fact: v.fact, validFrom: v.validFrom as string };
  throw bad("Invalid justification");
}
export function checkScope({ graphId, subject, revision }: G.Scope) {
  if (![graphId, subject, revision].every(Boolean)) throw bad("Invalid graph scope");
}
const body = (r?: J) => (r?.fact as Fact)?.value;
const intent = (g: Guard, actor: string) =>
  "patch" in g
    ? [actor, g.id, g.expectedVersion, g.patch, ...(g.expectedApproval !== undefined ? [g.expectedApproval] : [])]
    : ["delete", actor, g.entityType, g.id, g.expectedVersion];
function ids(cs: Action[], g?: Guard) {
  if (!g) return [...new Set(cs.flatMap((c) => [c.id, ...endpoints(c)]))];
  const [id, c] = [`node:${g.id}`, cs[0]] as const;
  if (c && !("patch" in g && cs.length === 1 && c.action === "upsert" && c.id === id))
    throw bad("Invalid conditional graph change");
  return [id];
}
function endpoints(row: Action | J) {
  const f = ("fact" in row ? row.fact : null) as Fact,
    v = f?.value;
  return f?.kind === "edge" && v && v.active !== false ? [v.fromId, v.toId].filter(text).map((id) => `node:${id}`) : [];
}
type BatchRejection = {
  readonly outcome: "rolled_back";
  readonly reason: "revoked_node" | "edge_blocked";
  readonly gaps: readonly G.WriteGap[];
};
const revokedGap = (entityId: string, fix: string): BatchRejection => ({
  outcome: "rolled_back",
  reason: "revoked_node",
  gaps: [{ code: "revoked_node", entityId, fix }],
});
const labelOf = (value: unknown) => (text(value) ? value : "unknown");
const edgeBlockedGap = (entityId: string, rel: unknown, from: unknown, to: unknown): BatchRejection => ({
  outcome: "rolled_back",
  reason: "edge_blocked",
  gaps: [
    {
      code: "edge_blocked",
      entityId,
      fix: `Relation ${labelOf(rel)} is not allowed between ${labelOf(from)} and ${labelOf(to)}.`,
    },
  ],
});
function blockedRejection(
  r: J,
  state: ReadonlyMap<string, J>,
  allows: EdgePolicy,
  scope: G.Scope,
): BatchRejection | undefined {
  const endpointIds = r.revokedAt ? [] : endpoints(r);
  if (!endpointIds.length) return undefined;
  const nodes = endpointIds.map((id) => state.get(id));
  const revokedIndex = nodes.findIndex((n) => n?.revokedAt);
  if (revokedIndex >= 0)
    return revokedGap(
      r.id,
      `Endpoint ${endpointIds[revokedIndex] ?? r.id} is deleted/revoked and cannot be linked. Use a live node ID.`,
    );
  const [from, to] = nodes.map((n) => body(n)?.entityType);
  const rel = body(r)?.relationType;
  return allows(rel, from, to, scope) ? undefined : edgeBlockedGap(r.id, rel, from, to);
}
function batch(cs: Action[], prior: readonly J[], allows: EdgePolicy, scope: G.Scope): { rows: J[] } | BatchRejection {
  const state = new Map(prior.map((r) => [r.id, r]));
  for (const c of cs) {
    if (c.action === "upsert" && c.id.startsWith("node:") && state.get(c.id)?.revokedAt)
      return revokedGap(
        c.id,
        `Node ${c.id} was deleted/revoked and cannot be recreated with the same ID. Use a new ID.`,
      );
    state.set(c.id, transition(c, state.get(c.id)));
  }
  const rows = [...new Set(cs.map((c) => state.get(c.id)))].filter((r) => r !== undefined);
  for (const r of rows) {
    const rejection = blockedRejection(r, state, allows, scope);
    if (rejection) return rejection;
  }
  return { rows };
}
const explicitApproval = (value: Rec, patch: Rec) => {
  const field = value.entityType === "statement" ? "acceptance" : value.entityType === "adr" ? "status" : undefined;
  return field && value[field] === "accepted" && patch[field] === "accepted";
};
const stampableNode = (row: J) => {
  const value = body(row);
  if (!row.id.startsWith("node:") || row.revokedAt || !value) return undefined;
  return value.authorKind === "agent" || value.fillMode === "agent" ? undefined : value;
};
const ownerApprovalTarget = (row: J, value: Rec, approval?: Guard) =>
  Boolean(
    approval && "patch" in approval && row.id === `node:${approval.id}` && explicitApproval(value, obj(approval.patch)),
  );
const approvalGap = (entityId: string): G.WriteGap => ({
  code: "unverified_evidence",
  entityId,
  field: "grounded-in",
  fix: "Link a readable source excerpt, external URL quote, or accepted decision before approving.",
});
const ownerApprovalRequiredGap = (entityId: string): G.WriteGap => ({
  code: "unverified_evidence",
  entityId,
  field: "ownerApproval",
  fix: "Owner approval requires an interactive human workspace owner.",
});

const isHasStatementEdge = (edge: J, statementId: string): boolean => {
  const ev = body(edge);
  return !edge.revokedAt && ev?.active !== false && ev?.relationType === "has-statement" && ev.toId === statementId;
};

const mergeEdgeRows = (existing: readonly J[], allRows: readonly J[]): J[] => {
  const merged = new Map(existing.map((r) => [r.id, r]));
  for (const r of allRows) if ((r.fact as Fact)?.kind === "edge") merged.set(r.id, r);
  return [...merged.values()];
};

const expectedApprovalKeys = new Set([
  "entityId",
  "fragmentField",
  "fragmentId",
  "fragmentDigest",
  "sourceId",
  "sourceLocator",
  "sourceDigest",
  "statementVersion",
]);

type ParsedExpectedApproval = Readonly<{
  sourceId: string;
  sourceLocator: string;
  sourceDigest: string;
  statementVersion: number;
  fragment?: Readonly<{ entityId: string; fragmentField: string; fragmentId: string; fragmentDigest: string }>;
}>;

const expectedApprovalGap = (entityId: string, fix: string): { gap: G.WriteGap } => ({
  gap: { code: "unverified_evidence", entityId, field: "expectedApproval", fix },
});

function parseExpectedFragment(raw: Rec): ParsedExpectedApproval["fragment"] | "invalid" {
  const vals = [raw.entityId, raw.fragmentField, raw.fragmentId, raw.fragmentDigest];
  if (vals.every((v) => v === undefined)) return undefined;
  const [entityId, fragmentField, fragmentId, fragmentDigest] = vals;
  if (!nonBlank(entityId) || !nonBlank(fragmentField) || !nonBlank(fragmentId) || !isHex64(fragmentDigest)) {
    return "invalid";
  }
  return { entityId, fragmentField, fragmentId, fragmentDigest: fragmentDigest.toLowerCase() };
}

const isPosSafeInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 1;
const asApprovalRec = (raw: unknown): Rec | undefined =>
  raw && typeof raw === "object" && !Array.isArray(raw) && Object.keys(raw).every((k) => expectedApprovalKeys.has(k))
    ? (raw as Rec)
    : undefined;
function parseExpectedSource(rec: Rec) {
  const { sourceId, sourceLocator, sourceDigest, statementVersion } = rec;
  if (!nonBlank(sourceId) || !nonBlank(sourceLocator) || !isHex64(sourceDigest) || !isPosSafeInt(statementVersion)) {
    return undefined;
  }
  return { sourceId, sourceLocator, sourceDigest: sourceDigest.toLowerCase(), statementVersion };
}
function parseExpectedApproval(raw: unknown): ParsedExpectedApproval | undefined {
  const rec = asApprovalRec(raw);
  const source = rec ? parseExpectedSource(rec) : undefined;
  const fragment = rec ? parseExpectedFragment(rec) : "invalid";
  return source && fragment !== "invalid" ? { ...source, ...(fragment ? { fragment } : {}) } : undefined;
}

async function incomingCardEdges(tx: Tx, allRows: readonly J[], statementId: string): Promise<string[]> {
  const existing = (await tx.liveEdges?.(statementId, new Date().toISOString())) ?? [];
  return mergeEdgeRows(existing, allRows).flatMap((edge) => {
    const ev = body(edge);
    return isHasStatementEdge(edge, statementId) && typeof ev?.fromId === "string" ? [ev.fromId] : [];
  });
}

async function hasBoundCardEdge(
  tx: Tx,
  allRows: readonly J[],
  statementId: string,
  policy?: NodeWritePolicy,
): Promise<boolean> {
  for (const cardId of await incomingCardEdges(tx, allRows, statementId)) {
    const key = `node:${cardId}`;
    const cardVal = liveNodeBody(allRows.find((r) => r.id === key) ?? (await tx.getByIds([key]))[0]);
    if (cardVal && policy?.(cardVal)?.groundingBlocks?.length) return true;
  }
  return false;
}

function staleDigestGap(statementId: string, field: string, digest: string): { gap: G.WriteGap } {
  return {
    gap: {
      code: "stale_fragment_digest",
      entityId: statementId,
      field,
      fix: `Update statement.fragmentDigest to ${digest} before approving.`,
    },
  };
}

async function loadCardBlocks(tx: Tx, allRows: readonly J[], entityId: string, policy?: NodeWritePolicy) {
  const key = `node:${entityId}`;
  const cardVal = liveNodeBody(allRows.find((r) => r.id === key) ?? (await tx.getByIds([key]))[0]);
  const blocks = cardVal ? policy?.(cardVal)?.groundingBlocks : undefined;
  return cardVal && blocks?.length ? { cardVal, blocks } : undefined;
}
function anchorMatchesExpected(value: Rec, fragExp: NonNullable<ParsedExpectedApproval["fragment"]>): boolean {
  const stmtId = value.fragmentId ?? value.fragmentStepId ?? value.fragmentField;
  return value.fragmentField === fragExp.fragmentField && stmtId === fragExp.fragmentId;
}
function checkFragmentDigests(
  statementId: string,
  field: string,
  digest: string,
  expDigest: string,
  stmtDigest: unknown,
): { gap: G.WriteGap } | undefined {
  if (digest !== expDigest) return staleDigestGap(statementId, field, digest);
  return isHex64(stmtDigest) && stmtDigest.toLowerCase() !== digest
    ? staleDigestGap(statementId, field, digest)
    : undefined;
}
async function resolveExpectedCardBinding(
  tx: Tx,
  allRows: readonly J[],
  statementId: string,
  value: Rec,
  fragExp: NonNullable<ParsedExpectedApproval["fragment"]>,
  policy?: NodeWritePolicy,
): Promise<{ binding: Rec } | { gap: G.WriteGap }> {
  if (!(await incomingCardEdges(tx, allRows, statementId)).includes(fragExp.entityId)) {
    return expectedApprovalGap(statementId, "Statement is not linked to the expected card via has-statement.");
  }
  const card = await loadCardBlocks(tx, allRows, fragExp.entityId, policy);
  if (!card) return expectedApprovalGap(statementId, "Expected card does not declare grounding blocks.");
  if (!anchorMatchesExpected(value, fragExp)) {
    return expectedApprovalGap(statementId, "Statement fragment anchor does not match the expected approval pair.");
  }
  const frag = extractDeclaredFragments(card.cardVal, card.blocks).find((f) => statementMatchesFragment(value, f));
  if (!frag) return { gap: approvalGap(statementId) };
  const refs = parseFragmentRefs(value.fragmentRefs);
  if (!refs) return expectedApprovalGap(statementId, "statement.fragmentRefs is malformed.");
  const digest = await fragmentDigestWithRefs(frag.text, refs);
  const gap = checkFragmentDigests(statementId, frag.field, digest, fragExp.fragmentDigest, value.fragmentDigest);
  if (gap) return gap;
  return {
    binding: { entityId: fragExp.entityId, fragmentField: frag.field, fragmentId: frag.id, fragmentDigest: digest },
  };
}

async function resolveExpectedBinding(
  tx: Tx,
  allRows: readonly J[],
  statementId: string,
  value: Rec,
  expected: ParsedExpectedApproval | undefined,
  policy?: NodeWritePolicy,
): Promise<{ binding: Rec } | { gap: G.WriteGap }> {
  if (expected?.fragment) {
    return resolveExpectedCardBinding(tx, allRows, statementId, value, expected.fragment, policy);
  }
  if (await hasBoundCardEdge(tx, allRows, statementId, policy)) {
    return expectedApprovalGap(
      statementId,
      "Card-bound approval requires complete expectedApproval (entityId, fragmentField, fragmentId, fragmentDigest, sourceId, sourceLocator, sourceDigest, statementVersion).",
    );
  }
  // Standalone approval carries no entityId/fragment fields, so attaching it to a card later cannot verify the card.
  return { binding: {} };
}

const withApproval = (row: J, ownerApproval: Rec): { row: J } => ({
  row: { ...row, fact: { ...obj(row.fact), ownerApproval } },
});

function parseGuardExpected(id: string, approval?: Guard): { expected?: ParsedExpectedApproval } | { gap: G.WriteGap } {
  const raw = approval && "patch" in approval ? approval.expectedApproval : undefined;
  if (raw === undefined) return {};
  const expected = parseExpectedApproval(raw);
  if (!expected) {
    return expectedApprovalGap(
      id,
      "expectedApproval is incomplete or invalid; include sourceId, sourceLocator, sourceDigest, statementVersion and all 4 fragment fields for card approval.",
    );
  }
  if (approval && expected.statementVersion !== approval.expectedVersion) {
    return expectedApprovalGap(id, "expectedApproval.statementVersion does not match the reviewed statement version.");
  }
  return { expected };
}

async function stampApproval(
  tx: Tx,
  allRows: readonly J[],
  scope: G.Scope,
  row: J,
  value: Rec,
  approval?: Guard,
  policy?: NodeWritePolicy,
): Promise<{ row: J } | { gap: G.WriteGap }> {
  const id = text(value.id) ? value.id : row.id;
  const textDigest = await fragmentTextDigest(decisionText(value));
  const meta = { by: scope.audit?.actor.id ?? scope.subject, at: new Date().toISOString(), textDigest };
  if (value.entityType !== "statement") {
    return withApproval(row, {
      version: value.version,
      status: value.status,
      sourceId: id,
      sourceKind: "decision",
      sourceLocator: decisionSourceLocator(value),
      sourceDigest: textDigest,
      ...meta,
    });
  }
  const parsed = parseGuardExpected(id, approval);
  if ("gap" in parsed) return parsed;
  const ground = await verifiedGroundBinding(tx, allRows, id, Date.now(), true, parsed.expected);
  if (!ground) return { gap: approvalGap(id) };
  const fragRes = await resolveExpectedBinding(tx, allRows, id, value, parsed.expected, policy);
  if ("gap" in fragRes) return fragRes;
  return withApproval(row, {
    version: value.version,
    sourceId: ground.sourceId,
    sourceKind: ground.kind,
    sourceLocator: ground.sourceLocator,
    sourceDigest: ground.sourceDigest,
    ...fragRes.binding,
    ...meta,
  });
}

const liveNodeBody = (row: J | undefined) => (row?.id.startsWith("node:") && !row.revokedAt ? body(row) : undefined);

async function ownerFact(
  tx: Tx,
  allRows: readonly J[],
  scope: G.Scope,
  row: J,
  approval?: Guard,
  policy?: NodeWritePolicy,
): Promise<{ row: J } | { gap: G.WriteGap }> {
  const value = liveNodeBody(row);
  if (!value) return { row };
  if (ownerApprovalTarget(row, value, approval)) return stampApproval(tx, allRows, scope, row, value, approval, policy);
  if (!stampableNode(row)) return { row };
  if (value.entityType !== "statement" && value.fillMode !== "deterministic" && !needsEvidence(scope, row))
    return { row: { ...row, fact: { ...obj(row.fact), ownerCreated: true } } };
  return { row };
}

async function applyOwnerChecks(
  tx: Tx,
  scope: G.Scope,
  rows: readonly J[],
  approval?: Guard,
  policy?: NodeWritePolicy,
): Promise<{ rows: J[]; gaps: G.WriteGap[] }> {
  if (!authorizedOwner(scope)) {
    const gaps = rows.flatMap((row) => {
      const value = liveNodeBody(row);
      return value && ownerApprovalTarget(row, value, approval)
        ? [ownerApprovalRequiredGap(text(value.id) ? value.id : row.id)]
        : [];
    });
    return { rows: [...rows], gaps };
  }
  const stamped: J[] = [];
  const gaps: G.WriteGap[] = [];
  for (const row of rows) {
    const res = await ownerFact(tx, rows, scope, row, approval, policy);
    if ("gap" in res) gaps.push(res.gap);
    else stamped.push(res.row);
  }
  return { rows: stamped, gaps };
}

type CycleLink = { from: string; to: string; group: string };

function cycleLink(row: J, groupOf: NonNullable<EdgePolicy["acyclicGroup"]>, at: number): CycleLink | undefined {
  if (row.revokedAt || !isVisible(row, at) || endpoints(row).length !== 2) return undefined;
  const value = body(row);
  if (!text(value?.fromId) || !text(value.toId)) return undefined;
  const group = groupOf(value.relationType);
  return group ? { from: value.fromId, to: value.toId, group } : undefined;
}

async function reaches(start: CycleLink, next: (id: string) => Promise<CycleLink[]>) {
  const pending = [start.to];
  const visited = new Set<string>();
  for (const id of pending) {
    if (id === start.from) return true;
    if (visited.has(id)) continue;
    visited.add(id);
    const links = await next(id);
    pending.push(...links.filter((link) => link.from === id && link.group === start.group).map((link) => link.to));
  }
  return false;
}

async function cyclicEdge(tx: Tx, rows: readonly J[], allows: EdgePolicy, at: number) {
  const groupOf = allows.acyclicGroup;
  if (!groupOf) return undefined;
  const atIso = new Date(at).toISOString();
  const changes = new Set(rows.map((row) => row.id));
  const links = (rows: readonly J[]) => rows.flatMap((row) => cycleLink(row, groupOf, at) ?? []);
  const pending = links(rows);
  const next = async (id: string) => {
    const existing = (await tx.liveEdges?.(id, atIso)) ?? (await tx.readEdges?.(id)) ?? (await tx.read?.());
    if (!existing) throw bad("Graph storage must support reading edges to enforce acyclicity");
    return [...pending, ...links(existing.filter((item) => !changes.has(item.id)))];
  };
  for (const row of rows) {
    const link = cycleLink(row, groupOf, at);
    if (link && (await reaches(link, next))) return row.id;
  }
  return undefined;
}

function activatingRequirement(row: J, previous?: J) {
  const card = liveNodeBody(row);
  return card?.entityType === "requirement" &&
    card.status === "active" &&
    text(card.id) &&
    liveNodeBody(previous)?.status === "draft"
    ? { card, id: card.id }
    : undefined;
}

const quoteFragments = (card: Rec, policy?: NodeWritePolicy) =>
  extractDeclaredFragments(card, policy?.(card)?.groundingBlocks ?? []);

async function approveQuoteRequirements(
  tx: Tx,
  scope: G.Scope,
  rows: readonly J[],
  prior: ReadonlyMap<string, J>,
  policy?: NodeWritePolicy,
) {
  const result = { rows: [...rows], gaps: [] as G.WriteGap[] };
  for (const row of rows) {
    const target = activatingRequirement(row, prior.get(row.id));
    if (!target) continue;
    const { card, id } = target;
    const candidates = await quoteApprovalCandidates(tx, rows, id, quoteFragments(card, policy));
    const [candidate] = candidates;
    if (!candidate) continue;
    if (!authorizedOwner(scope)) result.gaps.push(ownerApprovalRequiredGap(id));
    else if (candidates.length !== 1) result.gaps.push(approvalGap(id));
    else result.rows.push(await acceptQuoteCandidate(candidate, id, scope.subject));
  }
  return result;
}

type QuoteCandidate = NonNullable<Awaited<ReturnType<typeof quoteApprovalCandidate>>>;
async function acceptQuoteCandidate(
  { statement, value, fragment, ground }: QuoteCandidate,
  entityId: string,
  by: string,
) {
  const at = new Date().toISOString();
  const version = Number(value.version) + 1;
  return withApproval(
    {
      ...statement,
      fact: {
        ...obj(statement.fact),
        value: {
          ...value,
          version,
          acceptance: "accepted",
          updatedAt: at,
          updatedBy: by,
        },
      },
    },
    {
      version,
      by,
      at,
      textDigest: await fragmentTextDigest(decisionText(value)),
      sourceId: ground.sourceId,
      sourceKind: ground.kind,
      sourceLocator: ground.sourceLocator,
      sourceDigest: ground.sourceDigest,
      entityId,
      fragmentField: fragment.field,
      fragmentId: fragment.id,
      fragmentDigest: value.fragmentDigest,
    },
  ).row;
}

type Fragments = ReturnType<typeof extractDeclaredFragments>;
function quoteApprovalStatementId(edge: J, cardId: string) {
  const link = body(edge);
  return !edge.revokedAt &&
    link?.active === true &&
    link.relationType === "has-statement" &&
    link.fromId === cardId &&
    text(link.toId)
    ? link.toId
    : undefined;
}

async function quoteApprovalCandidates(tx: Tx, rows: readonly J[], cardId: string, fragments: Fragments) {
  const candidates = [];
  const existing = (await tx.liveEdges?.(cardId, new Date().toISOString())) ?? [];
  for (const edge of mergeEdgeRows(existing, rows)) {
    const id = quoteApprovalStatementId(edge, cardId);
    if (!id || rows.some((item) => item.id === `node:${id}`)) continue;
    const candidate = await quoteApprovalCandidate(tx, rows, id, fragments);
    if (candidate) candidates.push(candidate);
  }
  return candidates;
}

const eligibleQuoteProposal = (value: Rec) =>
  value.authorKind === "agent" &&
  value.acceptance === "proposed" &&
  value.freshness === "fresh" &&
  isPosSafeInt(value.version);
async function quoteApprovalCandidate(tx: Tx, rows: readonly J[], id: string, fragments: Fragments) {
  const [statement] = await tx.getByIds([`node:${id}`]);
  const value = liveNodeBody(statement);
  if (!statement || !value || !eligibleQuoteProposal(value)) return undefined;
  const fragment = await matchingQuoteFragment(value, fragments);
  if (!fragment) return undefined;
  const ground = await verifiedGroundBinding(tx, rows, id, Date.now(), true);
  return ground?.kind === "quote" ? { statement, value, fragment, ground } : undefined;
}

async function matchingQuoteFragment(value: Rec, fragments: Fragments) {
  const fragment = fragments.find((item) => statementMatchesFragment(value, item) && value.text === item.text);
  const refs = parseFragmentRefs(value.fragmentRefs);
  return fragment && refs && value.fragmentDigest === (await fragmentDigestWithRefs(fragment.text, refs))
    ? fragment
    : undefined;
}

const isQuoteWrite = (row: J, prior?: J) => body(prior)?.entityType === "quote" || body(row)?.entityType === "quote";
function quoteAuditMatches(audit: G.Scope["audit"], quote: Rec) {
  return (
    audit?.actor.kind === "agent" &&
    ["cli", "mcp"].includes(audit.via) &&
    quote.reportedBy === audit.actor.id &&
    quote.captureVia === audit.via
  );
}

function quoteWriteGap(scope: G.Scope, rows: readonly J[], prior: ReadonlyMap<string, J>): G.WriteGap | undefined {
  for (const row of rows) {
    const previous = prior.get(row.id);
    const quote = liveNodeBody(row);
    if (!isQuoteWrite(row, previous)) continue;
    if (previous || !quote || !quoteAuditMatches(scope.audit, quote))
      return { code: "unverified_evidence", entityId: row.id, fix: "Quotes are immutable CLI/MCP agent reports." };
  }
  return undefined;
}

async function checkedBatch(
  tx: Tx,
  scope: G.Scope,
  changes: Action[],
  prior: readonly J[],
  allows: EdgePolicy,
  deferredStatements: boolean,
  policy?: NodeWritePolicy,
  approval?: Guard,
) {
  const applied = batch(changes, prior, allows, scope);
  if (!("rows" in applied)) return applied;
  const priorMap = new Map(prior.map((row) => [row.id, row]));
  const quoteGap = quoteWriteGap(scope, applied.rows, priorMap);
  if (quoteGap) return { outcome: "rolled_back", gaps: [quoteGap] } as const;
  const at = Date.now();
  const cycle = await cyclicEdge(tx, applied.rows, allows, at);
  if (cycle !== undefined) {
    return {
      outcome: "rolled_back",
      reason: "edge_blocked",
      gaps: [{ code: "edge_blocked", entityId: cycle, fix: "Remove the link that creates a relation cycle." }],
    } satisfies BatchRejection;
  }
  const owned = await applyOwnerChecks(tx, scope, applied.rows, approval, policy);
  const quoted = await approveQuoteRequirements(tx, scope, owned.rows, priorMap, policy);
  const rows = await markCoverageGaps(tx, quoted.rows, policy);
  const gaps = [
    ...owned.gaps,
    ...quoted.gaps,
    ...(await validateReferences(tx, rows, policy, scope, deferredStatements)),
    ...(await validateDependentCards(tx, rows, priorMap, policy)),
    ...(await validateAboutEdgeLocks(tx, rows, at)),
    ...(await validateEvidence(tx, scope, rows, deferredStatements, policy)),
  ];
  if (gaps.length) return { outcome: "rolled_back", gaps } as const;
  return finalizeGroundingRows(tx, rows, priorMap, policy, at);
}

async function finalizeGroundingRows(
  tx: Tx,
  rows: readonly J[],
  priorMap: ReadonlyMap<string, J>,
  policy: NodeWritePolicy | undefined,
  at: number,
) {
  const aboutEdges = await syncFragmentRefAboutEdges(tx, rows, at);
  const extra = await collectGroundingInvalidations(tx, [...rows, ...aboutEdges], priorMap, policy, at);
  const merged = new Map(rows.map((row) => [row.id, row]));
  for (const row of [...aboutEdges, ...extra]) merged.set(row.id, row);
  return { rows: [...merged.values()] };
}
function transition(c: Action, row?: J): J {
  if (c.action === "support" && row) throw bad("Support already exists");
  if (c.action !== "revoke") return writeFact(c);
  if (!row || row.revokedAt || Date.parse(c.revokedAt) < Date.parse(row.validFrom)) throw bad("Invalid retraction");
  return { ...row, revokedAt: c.revokedAt };
}
function writeFact(c: Exclude<Action, { action: "revoke" }>): J {
  const fact = obj(c.fact);
  if (
    !Object.hasOwn(fact, "ownerApproval") &&
    !Object.hasOwn(fact, "coverageGap") &&
    !Object.hasOwn(fact, "ownerCreated")
  )
    return { id: c.id, fact: c.fact, validFrom: c.validFrom };
  const clean = { ...fact };
  delete clean.ownerApproval;
  delete clean.coverageGap;
  delete clean.ownerCreated;
  return { id: c.id, fact: clean, validFrom: c.validFrom };
}
function topic(k: unknown, r: boolean, e: boolean) {
  if (k === "node") return r ? "entity.deleted" : e ? "entity.updated" : "entity.created";
  if (k === "edge") return r ? "relation.deleted" : "relation.created";
  return r ? "graph.revoked" : "graph.supported";
}
function translationHint(kind: unknown, row: J, value: Rec, prior?: J) {
  if (kind !== "node") return {};
  const previous = obj(obj(prior?.fact).value);
  const changedTextFields = row.revokedAt
    ? []
    : Object.keys(value).filter((field) => {
        const text = value[field];
        return typeof text === "string" && text.trim() !== "" && text !== previous[field];
      });
  return { translationChanged: changedTextFields.length > 0, changedTextFields };
}
function events(sc: G.Scope, req: string, prior: readonly J[], rows: readonly J[], act?: string) {
  const live = new Map(prior.filter((r) => !r.revokedAt).map((r) => [r.id, r]));
  const base = {
    workspaceId: sc.graphId,
    ...(sc.audit ? { audit: sc.audit } : { actor: sc.subject }),
    occurredAt: new Date().toISOString(),
  };
  return rows.map((row, i) => {
    const { id, revokedAt } = row;
    const { kind, value } = obj(row.fact);
    const v = obj(value);
    const entityType = [v.entityType, v.type].find(text);
    const entityId = [v.id, id].find(text) ?? id;
    const name = act === "move" ? "relation.updated" : topic(kind, !!revokedAt || act === "unlink", live.has(id));
    const summary = [v.title, v.name].find(text) ?? entityId;
    const edgeFields =
      kind === "edge"
        ? {
            relationType: [v.relationType].find(text),
            fromId: [v.fromId].find(text),
            toId: [v.toId].find(text),
          }
        : undefined;
    const payload = {
      id,
      ownerApproval: obj(row.fact).ownerApproval,
      coverageGap: obj(row.fact).coverageGap,
      kind: [kind].find(text),
      entityType,
      version: v.version,
      revokedAt,
      ...edgeFields,
    };
    const fields = Object.fromEntries(Object.entries(payload).filter(([, x]) => x !== undefined));
    const entry = { ...base, id: `${req}:${String(i)}`, topic: name, entityId, summary, payload: fields };
    if (!entityType) return entry;
    return { ...entry, entityType, ...translationHint(kind, row, v, live.get(id)) };
  });
}
const current = (r: J | undefined, at: number) =>
  r && !r.revokedAt && isVisible(r, at) && (r.fact as Fact)?.kind === "node" ? body(r) : undefined;
const patchVersionOk = (g: Extract<Guard, { patch: unknown }>, v: Rec | undefined) =>
  g.expectedVersion === 0
    ? !v && g.observedVersion === 0
    : v?.version === g.expectedVersion && g.observedVersion === g.expectedVersion;
async function guard(tx: Tx, g: Guard, prior: J[], cs: Action[]) {
  const v = current(prior[0], Date.now());
  if ("patch" in g) return patchVersionOk(g, v) ? undefined : ("version" as const);
  if (!v || v.version !== g.expectedVersion) return "version" as const;
  if (![v.entityType === g.entityType, v.id === g.id].every(Boolean)) return "version" as const;
  return revokeEntity(tx, g, prior, cs);
}
async function revokeEntity(tx: Tx, g: Exclude<Guard, { patch: unknown }>, prior: J[], cs: Action[]) {
  const revokedAt = new Date().toISOString();
  if (g.ownedEdge) {
    const edges = await ownedEdges(tx, g.id, revokedAt, g.ownedEdge);
    if (!edges) return "relations" as const;
    prior.push(...edges);
    for (const edge of edges) cs.push({ action: "revoke", id: edge.id, revokedAt });
  } else if ((await tx.hasLiveEdges?.(g.id, revokedAt)) !== false) return "relations" as const;
  return void cs.push({ action: "revoke", id: `node:${g.id}`, revokedAt });
}
async function ownedEdges(
  tx: Tx,
  id: string,
  at: string,
  owned: NonNullable<Exclude<Guard, { patch: unknown }>["ownedEdge"]>,
) {
  const edges = await tx.liveEdges?.(id, at);
  const endpoint = owned.side === "from" ? "fromId" : "toId";
  if (
    !edges ||
    edges.length > 1 ||
    edges.some((edge) => {
      const value = body(edge);
      return value?.relationType !== owned.relationType || value[endpoint] !== id;
    })
  )
    return undefined;
  return edges;
}
const orderedOf = (c: Cond | undefined) => (c && "ordered" in c ? c.ordered : undefined);
const overlayOf = (c: Cond | undefined) => (c && "overlay" in c ? c : undefined);
const split = (c: Cond | undefined, raw: readonly G.Change[]) => {
  const [o, oc] = [orderedOf(c), overlayOf(c)];
  if (raw.length && (o || oc)) throw bad(oc ? "Invalid overlay graph change" : "Invalid ordered graph change");
  return [o, c && !("ordered" in c) && !("overlay" in c) ? c : undefined, oc] as const;
};
const prevOverlay = (row?: J) => (row && !row.revokedAt ? (row.fact as { value?: Ov } | undefined)?.value : undefined);
async function overlay(tx: Tx, rid: string, k: string, o: Over, s: AbortSignal): Promise<G.ApplyOutcome> {
  const { id, entityType, overlay: ov } = o;
  const [now, nodeId, ovId] = [new Date().toISOString(), `node:${id}`, `overlay:${id}:${ov.l}`];
  const rows = await tx.getByIds([nodeId, ovId]);
  const find = (rowId: string) => rows.find((r) => r.id === rowId);
  const v = current(find(nodeId), Date.parse(now));
  if (!v || v.version !== ov.s || v.entityType !== entityType || v.id !== id)
    return { outcome: "rolled_back", conflict: "source" };
  const prev = prevOverlay(find(ovId)) ?? { revision: 0, fields: {} };
  if (prev.revision !== ov.r) return { outcome: "rolled_back", conflict: "overlay", value: { entity: prev } };
  const fields = { ...prev.fields, ...ov.f };
  const next: Ov = { entityId: id, locale: ov.l, sourceVersion: ov.s, revision: prev.revision + 1, fields };
  s.throwIfAborted();
  await tx.upsert([{ id: ovId, fact: { kind: "overlay", value: next }, validFrom: now }]);
  await tx.record(rid, canonical({ intent: k, value: { entity: next } }), []);
  return { outcome: "committed", value: { entity: next } };
}
type Ranked = Awaited<ReturnType<typeof place>>;
const resultValue = (r: Ranked, g: Guard | undefined, rs: J[], p?: J) =>
  r?.value ?? (g && "patch" in g ? { entity: body(rs[0] ?? p), ...(!rs.length && { unchanged: true }) } : undefined);
const encode = (k: string, v: G.ApplyOutcome["value"]) => (v ? canonical({ intent: k, value: v }) : k);
function replay(prev: string, key: string, withValue: boolean, guarded: boolean): G.ApplyOutcome | undefined {
  const s = (withValue ? JSON.parse(prev) : { intent: prev }) as { intent: string; value?: G.ApplyOutcome["value"] };
  if (s.intent === key) return s.value && { outcome: "committed" as const, value: s.value };
  if (guarded && !withValue) return { outcome: "rolled_back" };
  throw bad("request conflict");
}
const requestKey = (actor: string, cs: Action[], o?: G.OrderedEdge, g?: Guard, oc?: Over) =>
  canonical(oc ? ["overlay", actor, oc.id, oc.overlay] : o ? orderedIntent(o, actor) : g ? intent(g, actor) : cs);
type MainReq = { id: string; cs: Action[]; key: string; g?: Guard | undefined; act?: string };
const deltaOf = (r: MainReq, k: Ranked) => k?.changes?.map(parse) ?? r.cs;
async function applyMain(
  tx: Tx,
  r: MainReq,
  ranked: Ranked,
  sig: AbortSignal,
  a: EdgePolicy,
  sc: G.Scope,
  deferredStatements: boolean,
  policy?: NodeWritePolicy,
) {
  const delta = deltaOf(r, ranked);
  const keys = ranked ? delta.flatMap(endpoints) : ids(r.cs, r.g);
  const prior = keys.length ? [...(await tx.getByIds(keys))] : [];
  const conflict = r.g && (await guard(tx, r.g, prior, delta));
  if (conflict) return { outcome: "rolled_back" as const, conflict };
  const checked = await checkedBatch(tx, sc, delta, prior, a, deferredStatements, policy, r.g);
  if (!("rows" in checked)) return checked;
  const rs = checked.rows;
  sig.throwIfAborted();
  if (rs.length) await tx.upsert(rs);
  const value = resultValue(ranked, r.g, rs, prior[0]);
  await tx.record(r.id, encode(r.key, value), events(sc, r.id, prior, rs, r.act));
  return value && { outcome: "committed" as const, value };
}
type Chunk = NonNullable<Parameters<G.Graph["apply"]>[5]>;
const batchProgress = (c: Chunk, sc: G.Scope, id: string) => ({
  id: `${id}:progress`,
  workspaceId: sc.graphId,
  topic: "fill.chunk.completed",
  entityId: c.progress.runId,
  ...(sc.audit ? { audit: sc.audit } : { actor: sc.subject }),
  occurredAt: new Date().toISOString(),
  payload: c.progress,
});
function batchCommitted(
  c: Chunk,
  sc: G.Scope,
  id: string,
  changes: ReturnType<typeof events>,
  targets: readonly G.BatchTranslationTarget[],
  rows: readonly J[],
) {
  const counts: Record<string, number> = {};
  const types = new Set<string>();
  for (const change of changes) {
    counts[change.topic] = (counts[change.topic] ?? 0) + 1;
    if ("entityType" in change && text(change.entityType)) types.add(change.entityType);
  }
  for (const row of rows) {
    const v = obj(obj(row.fact).value);
    const kind = [v.entityType, v.type, v.relationType].find(text);
    if (kind) types.add(kind);
  }
  return {
    ...batchProgress(c, sc, id),
    id: `${id}:committed`,
    topic: "graph.batch.committed",
    payload: {
      runId: c.progress.runId,
      requestId: id,
      affectedTypes: [...types].sort(),
      counts,
      hasTranslationTargets: targets.length > 0,
    },
  };
}
function translationTarget(value: unknown): G.BatchTranslationTarget | undefined {
  const { id, entityType, version } = obj(value);
  if (!text(id) || !text(entityType) || typeof version !== "number" || !Number.isSafeInteger(version)) return;
  return { id, entityType, version };
}
function batchTargets(rows: readonly J[], prior: readonly J[]): G.BatchTranslationTarget[] {
  const previous = new Map(prior.map((row) => [row.id, row]));
  return rows.flatMap((row) => {
    const fact = row.fact as Fact;
    if (row.revokedAt || fact?.kind !== "node") return [];
    const before = previous.get(row.id);
    if (before && !before.revokedAt && canonical(before.fact) === canonical(row.fact)) return [];
    const target = translationTarget(fact.value);
    return target ? [target] : [];
  });
}
function targetPage(payload: string, offset: number, limit: number) {
  const { translation } = obj(JSON.parse(payload));
  const { schema, targets } = obj(translation);
  if (schema !== 1 || !Array.isArray(targets)) throw new Error("Batch translation targets unavailable");
  const end = offset + limit;
  const items = targets.slice(offset, end).map((raw: unknown) => {
    const target = translationTarget(raw);
    if (!target) throw new Error("Invalid batch translation target");
    return target;
  });
  return { items, ...(end < targets.length ? { nextOffset: end } : {}) };
}
const validPage = (offset: number, limit: number) =>
  Number.isSafeInteger(offset) && offset >= 0 && Number.isSafeInteger(limit) && limit >= 1 && limit <= 1000;
export const listBatchTranslationTargets =
  (st: G.GraphStorage): NonNullable<G.Graph["listBatchTranslationTargets"]> =>
  async (scope, requestId, offset, limit, signal) => {
    checkScope(scope);
    if (!requestId || !validPage(offset, limit)) throw bad("Invalid batch target page");
    let payload: string | undefined;
    const result = await st.transaction(scope, signal, async (tx) => {
      payload = await tx.receipt(requestId);
    });
    signal.throwIfAborted();
    if (result.outcome !== "committed" || !payload) throw new Error("Batch receipt unavailable");
    return targetPage(payload, offset, limit);
  };

const checkpointKey = (requestId: string) => `${requestId}:translation-offset`;
async function readCheckpointState(tx: Tx, requestId: string) {
  const raw = await tx.receipt(checkpointKey(requestId));
  if (!raw) return undefined;
  const parsed = obj(JSON.parse(raw));
  if (typeof parsed.offset !== "number" || typeof parsed.total !== "number") {
    throw new Error("Invalid batch translation checkpoint");
  }
  return { offset: parsed.offset, total: parsed.total };
}
async function readLegacyOffset(tx: Tx, requestId: string) {
  const payload = await tx.receipt(requestId);
  if (!payload) throw new Error("Batch receipt unavailable");
  const receipt = obj(JSON.parse(payload));
  const translation = obj(receipt.translation);
  if (translation.schema !== 1 || !Array.isArray(translation.targets)) throw new Error("Invalid batch receipt");
  return {
    offset: typeof translation.offset === "number" ? translation.offset : 0,
    total: translation.targets.length,
  };
}
export function batchTranslationProgress(st: G.GraphStorage) {
  async function access(scope: G.Scope, requestId: string, signal: AbortSignal, offset?: number) {
    checkScope(scope);
    let current = 0;
    const result = await st.transaction(scope, signal, async (tx) => {
      const saved = await readCheckpointState(tx, requestId);
      const state = saved ?? (await readLegacyOffset(tx, requestId));
      current = state.offset;
      if (offset === undefined || offset <= current) return;
      if (offset !== current + 1 || offset > state.total) {
        throw new Error("Invalid batch translation checkpoint");
      }
      const nextPayload = canonical({ offset, total: state.total });
      if (saved) {
        if (!tx.updateReceipt) throw new Error("Invalid batch translation checkpoint");
        await tx.updateReceipt(checkpointKey(requestId), nextPayload);
      } else {
        await tx.record(checkpointKey(requestId), nextPayload);
      }
    });
    if (result.outcome !== "committed") throw new Error("Batch translation checkpoint unavailable");
    return current;
  }
  return {
    batchTranslationOffset: (scope: G.Scope, requestId: string, signal: AbortSignal) =>
      access(scope, requestId, signal),
    async checkpointBatchTranslation(scope: G.Scope, requestId: string, offset: number, signal: AbortSignal) {
      await access(scope, requestId, signal, offset);
    },
  };
}

function prepareChunk(c: Chunk, prior: readonly J[]) {
  const at = Date.now();
  try {
    return c.prepare(prior.filter((row) => !row.revokedAt && isVisible(row, at)));
  } catch {
    return undefined;
  }
}
const rollback = { outcome: "rolled_back" } as const;
async function applyChunk(
  st: G.GraphStorage,
  allows: EdgePolicy,
  sc: G.Scope,
  id: string,
  sig: AbortSignal,
  c: Chunk,
  deferredStatements: boolean,
  policy?: NodeWritePolicy,
) {
  const key = canonical(["batch", sc.subject, c.intent, c.progress]);
  const known = new Set(c.ids);
  let decision: G.ApplyOutcome = rollback;
  const out = await st.transaction(sc, sig, async (tx) => {
    const prev = await tx.receipt(id);
    if (prev !== undefined) return void (decision = replay(prev, key, true, false) ?? rollback);
    const prior = await tx.getByIds([...known]);
    const prepared = prepareChunk(c, prior);
    if (!prepared) return;
    const delta = prepared.changes.map(parse);
    if (ids(delta).some((id) => !known.has(id))) throw bad("Undeclared batch fact");
    const checked = await checkedBatch(tx, sc, delta, prior, allows, deferredStatements, policy);
    if (!("rows" in checked)) {
      decision = checked;
      return;
    }
    const rs = checked.rows;
    sig.throwIfAborted();
    if (rs.length) await tx.upsert(rs);
    const value = { entity: prepared.items };
    const targets = batchTargets(rs, prior);
    const receipt = canonical({ intent: key, value, translation: { schema: 1, targets } });
    const changes = events(sc, id, prior, rs);
    const committed = batchCommitted(c, sc, id, changes, targets, rs);
    await tx.record(id, receipt, [batchProgress(c, sc, id), committed], [committed]);
    decision = { outcome: "committed", value };
  });
  return out.outcome === "committed" ? decision : out;
}
export const write =
  (
    st: G.GraphStorage,
    allows: EdgePolicy = () => true,
    inAtomic: () => boolean = () => false,
    policy?: NodeWritePolicy,
  ): G.Graph["apply"] =>
  async (sc, id, raw, sig, condition, chunk) => {
    checkScope(sc);
    if (!id) throw bad("Invalid graph request");
    if (sig.aborted) return { outcome: "rolled_back" as const };
    if (chunk) {
      if (condition || raw.length) throw bad("Batch cannot mix with other graph changes");
      return applyChunk(st, allows, sc, id, sig, chunk, inAtomic(), policy);
    }
    return writeChanges(st, allows, sc, id, raw, sig, inAtomic(), condition, policy);
  };
async function writeChanges(
  st: G.GraphStorage,
  allows: EdgePolicy,
  sc: G.Scope,
  id: string,
  raw: readonly G.Change[],
  sig: AbortSignal,
  deferredStatements: boolean,
  condition?: Cond,
  policy?: NodeWritePolicy,
) {
  const [o, g, oc] = split(condition, raw);
  const cs = raw.map(parse),
    key = requestKey(sc.subject, cs, o, g, oc);
  const withValue = Boolean((g && "patch" in g) || o || oc);
  let decision: G.ApplyOutcome | undefined;
  const out = await st.transaction(sc, sig, async (tx) => {
    const prev = await tx.receipt(id);
    const ranked = await place(tx, o, sc.subject, prev !== undefined);
    if (ranked?.conflict) return void (decision = { outcome: "rolled_back", conflict: ranked.conflict });
    if (prev !== undefined) return void (decision = replay(prev, key, withValue, Boolean(condition)));
    if (oc) return void (decision = await overlay(tx, id, key, oc, sig));
    decision = await applyMain(
      tx,
      { id, cs, key, g, ...(o && { act: o.action }) },
      ranked,
      sig,
      allows,
      sc,
      deferredStatements,
      policy,
    );
  });
  return out.outcome === "committed" ? (decision ?? out) : out;
}
