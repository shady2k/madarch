import type { GraphTransaction, Justification, Scope } from "@madarch/contract-graph";
import { isVisible } from "./placement.ts";

export type Row = Readonly<Record<string, unknown>>;
export type GroundableBlockKind = "field" | "step-list" | "text-list";
export type GroundableBlockRule = Readonly<{ field: string; kind: GroundableBlockKind; required?: boolean }>;
export type FragmentEntry = Readonly<{ field: string; id: string; text: string; required: boolean }>;
export type VerifiedSource = Readonly<{ kind: "file" | "external" | "decision"; sourceDigest: string }>;

export const obj = (value: unknown): Row =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Row) : {};
export const bodyOf = (row: Justification): Row => obj(obj(row.fact)["value"]);
export const kindOf = (row: Justification): unknown => obj(row.fact)["kind"];
export const isLive = (row: Justification, at: number): boolean => !row.revokedAt && isVisible(row, at);
export const isStmt = (value: Row): boolean => value["entityType"] === "statement";
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const isHex64 = (value: unknown): value is string => typeof value === "string" && /^[a-f\d]{64}$/i.test(value);
const nonBlank = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

export function normalizeFragmentText(raw: string): string {
  return raw
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .trim();
}

export async function sha256Hex(text: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function fragmentTextDigest(raw: string): Promise<string> {
  return sha256Hex(normalizeFragmentText(raw));
}

export const isDelegatedAudit = (audit: NonNullable<Scope["audit"]>): boolean =>
  Boolean(audit.runId || audit.issuedBy || audit.causedBy || audit.effectivePrincipal.scope.allowedOperations);

export function isAutomationScope(scope: Scope): boolean {
  const audit = scope.audit;
  if (!audit) return false;
  if (isDelegatedAudit(audit)) return true;
  if (audit.actor.kind === "agent" || audit.actor.kind === "automation") return true;
  return audit.via === "cli" || audit.via === "mcp" || audit.via === "webhook" || audit.via.startsWith("automation:");
}

export function authorizedOwner(scope: Scope): boolean {
  const audit = scope.audit;
  return Boolean(
    audit &&
    !isAutomationScope(scope) &&
    (audit.actor.kind === "user" || (audit.actor.kind === "system" && audit.actor.id === "local")) &&
    audit.effectivePrincipal.scope.permissions.includes("workspace.owner"),
  );
}

function parseListValue(value: unknown): readonly unknown[] | undefined {
  if (value == null) return [];
  if (Array.isArray(value)) return value as readonly unknown[];
  if (typeof value !== "string") return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? (parsed as readonly unknown[]) : undefined;
  } catch {
    return undefined;
  }
}

function stepFragments(field: string, value: unknown): FragmentEntry[] {
  const items = parseListValue(value) ?? [];
  return items.map((raw, index) => {
    const item = obj(raw);
    const id = nonBlank(item["id"]) ? item["id"] : `item-${String(index)}`;
    const parts = [item["label"], item["note"]].filter(nonBlank);
    return { field, id, text: parts.join(" — "), required: true };
  });
}

function textListEntry(field: string, raw: unknown, index: number): FragmentEntry | undefined {
  if (typeof raw === "string") {
    return raw.trim() ? { field, id: `item-${String(index)}`, text: raw, required: true } : undefined;
  }
  const item = obj(raw);
  const id = nonBlank(item["id"]) ? item["id"] : `item-${String(index)}`;
  const text = nonBlank(item["text"]) ? item["text"] : nonBlank(item["label"]) ? item["label"] : "";
  return text ? { field, id, text, required: true } : undefined;
}

function textListFragments(field: string, value: unknown): FragmentEntry[] {
  return (parseListValue(value) ?? []).flatMap((raw, index) => {
    const entry = textListEntry(field, raw, index);
    return entry ? [entry] : [];
  });
}

export function extractDeclaredFragments(value: Row, blocks: readonly GroundableBlockRule[]): FragmentEntry[] {
  const out: FragmentEntry[] = [];
  for (const block of blocks) {
    const raw = value[block.field];
    if (block.kind === "step-list") out.push(...stepFragments(block.field, raw));
    else if (block.kind === "text-list") out.push(...textListFragments(block.field, raw));
    else if (nonBlank(raw))
      out.push({ field: block.field, id: block.field, text: raw, required: Boolean(block.required) });
    else if (block.required) out.push({ field: block.field, id: block.field, text: "", required: true });
  }
  return out;
}

const locatorKeys = ["source", "path", "commitSha"];
const hasLocator = (ev: Row) => locatorKeys.every((key) => nonBlank(ev[key]));
const sameLocator = (ev: Row, src: Row) => hasLocator(ev) && locatorKeys.every((key) => ev[key] === src[key]);

export function validSourceEvidence(evidence: Row): boolean {
  const { digest, lineStart, lineEnd } = evidence;
  return (
    hasLocator(evidence) &&
    isHex64(digest) &&
    Number.isSafeInteger(lineStart) &&
    Number.isSafeInteger(lineEnd) &&
    Number(lineStart) > 0 &&
    Number(lineEnd) >= Number(lineStart)
  );
}

function lineSlice(text: string, start: number, end: number): string | undefined {
  const lines = text.split(/\r?\n/);
  if (start < 0 || end < start || end >= lines.length) return undefined;
  return lines.slice(start, end + 1).join("\n");
}

function sourceFragments(source: Row, evidence: Row): (string | undefined)[] {
  const sourceEvidence = obj(source["evidence"]);
  const fileLike =
    source["fillMode"] === "deterministic" || source["entityType"] === "document" || source["entityType"] === "note";
  if (!fileLike || !sameLocator(evidence, sourceEvidence)) return [];
  const offset = source["sourceLineStart"] ?? sourceEvidence["lineStart"];
  const { lineStart, lineEnd } = evidence;
  if (![offset, lineStart, lineEnd].every(Number.isSafeInteger)) return [];
  const start = Number(lineStart) - Number(offset);
  const end = Number(lineEnd) - Number(offset);
  return [source["content"], source["code"], source["body"], source["text"]].map((text) =>
    typeof text === "string" ? lineSlice(text, start, end) : undefined,
  );
}

function isHttpUrl(value: unknown): value is string {
  if (!nonBlank(value)) return false;
  try {
    const u = new URL(value);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

const externalTypes = new Set(["document", "research", "note", "external-system"]);
const acceptedDecision = (value: Row) =>
  isStmt(value) ? value["acceptance"] === "accepted" : value["entityType"] === "adr" && value["status"] === "accepted";

export const decisionText = (value: Row): string =>
  nonBlank(value["text"]) ? value["text"] : nonBlank(value["decision"]) ? value["decision"] : str(value["title"]);

export async function verifyDecisionSource(sourceRow: Justification | undefined): Promise<VerifiedSource | undefined> {
  if (!sourceRow) return undefined;
  const value = bodyOf(sourceRow);
  const approval = obj(obj(sourceRow.fact)["ownerApproval"]);
  if (!acceptedDecision(value) || typeof value["version"] !== "number" || approval["version"] !== value["version"]) {
    return undefined;
  }
  const saved = nonBlank(approval["sourceDigest"]) ? approval["sourceDigest"] : approval["textDigest"];
  return { kind: "decision", sourceDigest: nonBlank(saved) ? saved : await fragmentTextDigest(decisionText(value)) };
}

async function verifyExternalSource(source: Row, evidence: Row): Promise<VerifiedSource | undefined> {
  const allowed = externalTypes.has(str(source["entityType"])) || evidence["sourceKind"] === "external";
  if (!allowed || !isHttpUrl(evidence["url"]) || !nonBlank(evidence["quote"]) || !isHex64(evidence["digest"])) {
    return undefined;
  }
  const digest = await fragmentTextDigest(evidence["quote"]);
  return digest === evidence["digest"].toLowerCase() ? { kind: "external", sourceDigest: digest } : undefined;
}

async function verifyFileSource(source: Row, evidence: Row): Promise<VerifiedSource | undefined> {
  if (!isHex64(evidence["digest"])) return undefined;
  const target = evidence["digest"].toLowerCase();
  for (const fragment of sourceFragments(source, evidence)) {
    if (!fragment?.trim()) continue;
    const rawHex = await sha256Hex(fragment);
    const normHex = await fragmentTextDigest(fragment);
    if (rawHex === target || normHex === target) return { kind: "file", sourceDigest: rawHex };
  }
  return undefined;
}

export async function verifySourceRow(sourceRow: Justification, evidence: Row): Promise<VerifiedSource | undefined> {
  const source = bodyOf(sourceRow);
  return (
    (await verifyFileSource(source, evidence)) ??
    (await verifyExternalSource(source, evidence)) ??
    (await verifyDecisionSource(sourceRow))
  );
}

export function statementMatchesFragment(statement: Row, frag: FragmentEntry): boolean {
  if (!isStmt(statement) || statement["fragmentField"] !== frag.field) return false;
  const storedId = statement["fragmentId"] ?? statement["fragmentStepId"];
  return storedId == null ? frag.id === frag.field : storedId === frag.id;
}

export async function fragmentDigestMatches(statement: Row, frag: FragmentEntry): Promise<boolean> {
  const digest = statement["fragmentDigest"];
  return isHex64(digest) && digest.toLowerCase() === (await fragmentTextDigest(frag.text));
}

export interface InvalidationPolicy {
  readonly groundingBlocks?: readonly GroundableBlockRule[];
  readonly supportsNeedsReview?: boolean;
  readonly reviewStatusField?: string;
}

const bumpedVersion = (value: Row): number =>
  typeof value["version"] === "number" && Number.isSafeInteger(value["version"]) ? value["version"] + 1 : 1;

function markStatementNeedsReview(
  row: Justification,
  reason: string,
  atIso: string,
  keepVersion = false,
): Justification | undefined {
  const value = bodyOf(row);
  if (value["acceptance"] === "needs-review" && value["freshness"] === "stale") return undefined;
  const nextValue = {
    ...value,
    acceptance: "needs-review",
    freshness: "stale",
    staleReason: reason,
    version: keepVersion ? value["version"] : bumpedVersion(value),
    updatedAt: atIso,
  };
  const nextFact = { ...obj(row.fact), value: nextValue };
  delete (nextFact as Record<string, unknown>)["ownerApproval"];
  return { id: row.id, fact: nextFact, validFrom: row.validFrom };
}

function markCardNeedsReview(
  row: Justification,
  policy: InvalidationPolicy | undefined,
  atIso: string,
  keepVersion = false,
): Justification | undefined {
  const value = bodyOf(row);
  const statusField = policy?.reviewStatusField ?? "status";
  if (!policy?.supportsNeedsReview || value[statusField] !== "active") return undefined;
  return {
    id: row.id,
    fact: {
      ...obj(row.fact),
      value: {
        ...value,
        [statusField]: "needs-review",
        version: keepVersion ? value["version"] : bumpedVersion(value),
        updatedAt: atIso,
      },
    },
    validFrom: row.validFrom,
  };
}

async function liveIncidentEdges(
  tx: GraphTransaction,
  id: string,
  atIso: string,
  overrides: ReadonlyMap<string, Justification>,
) {
  const existing = (await tx.liveEdges?.(id, atIso)) ?? [];
  const merged = new Map(existing.map((row) => [row.id, row]));
  for (const [k, row] of overrides) if (kindOf(row) === "edge") merged.set(k, row);
  return [...merged.values()].filter((row) => !row.revokedAt && bodyOf(row)["active"] !== false);
}

async function loadLiveNode(
  tx: GraphTransaction,
  id: string,
  at: number,
  overrides: ReadonlyMap<string, Justification>,
) {
  const key = `node:${id}`;
  const row = overrides.get(key) ?? (await tx.getByIds([key]))[0];
  return row && kindOf(row) === "node" && isLive(row, at) ? row : undefined;
}

async function changedBlockFields(prior: Row, next: Row, blocks: readonly GroundableBlockRule[]): Promise<Set<string>> {
  const changed = new Set<string>();
  const prevMap = new Map(extractDeclaredFragments(prior, blocks).map((f) => [`${f.field}::${f.id}`, f.text]));
  const nextMap = new Map(extractDeclaredFragments(next, blocks).map((f) => [`${f.field}::${f.id}`, f.text]));
  for (const [key, text] of nextMap) {
    const oldText = prevMap.get(key);
    if (oldText !== undefined && (await fragmentTextDigest(oldText)) !== (await fragmentTextDigest(text))) {
      changed.add(key.split("::")[0] ?? "");
    }
  }
  for (const [key] of prevMap) if (!nextMap.has(key)) changed.add(key.split("::")[0] ?? "");
  return changed;
}

type InvCtx = {
  tx: GraphTransaction;
  at: number;
  atIso: string;
  overrides: Map<string, Justification>;
  staleStatements: Map<string, string>;
  staleCards: Set<string>;
  getPolicy?: ((node: Row) => InvalidationPolicy | undefined) | undefined;
};

async function scanSourceRevoke(ctx: InvCtx, sourceId: string): Promise<void> {
  for (const edge of await liveIncidentEdges(ctx.tx, sourceId, ctx.atIso, ctx.overrides)) {
    const v = bodyOf(edge);
    if (v["relationType"] === "grounded-in" && v["toId"] === sourceId && typeof v["fromId"] === "string") {
      ctx.staleStatements.set(v["fromId"], "source_revoked");
    }
  }
}

function scanEdgeChange(ctx: InvCtx, row: Justification): void {
  const v = bodyOf(row);
  if (!row.revokedAt && v["active"] !== false) return;
  if (v["relationType"] === "grounded-in" && typeof v["fromId"] === "string")
    ctx.staleStatements.set(v["fromId"], "grounding_unlinked");
  else if (v["relationType"] === "has-statement" && typeof v["fromId"] === "string") ctx.staleCards.add(v["fromId"]);
}

const outgoingStatementId = (edge: Justification, ownerId: string): string | undefined => {
  const ev = bodyOf(edge);
  return ev["relationType"] === "has-statement" && ev["fromId"] === ownerId && typeof ev["toId"] === "string"
    ? ev["toId"]
    : undefined;
};

const incomingCardId = (edge: Justification, stmtId: string): string | undefined => {
  const v = bodyOf(edge);
  return v["relationType"] === "has-statement" && v["toId"] === stmtId && typeof v["fromId"] === "string"
    ? v["fromId"]
    : undefined;
};

async function markIfChangedBlock(ctx: InvCtx, toId: string, changed: ReadonlySet<string>): Promise<void> {
  const stmt = await loadLiveNode(ctx.tx, toId, ctx.at, ctx.overrides);
  if (stmt && changed.has(str(bodyOf(stmt)["fragmentField"]))) ctx.staleStatements.set(toId, "fragment_changed");
}

async function markAffectedStatements(ctx: InvCtx, id: string, changed: ReadonlySet<string>): Promise<void> {
  for (const edge of await liveIncidentEdges(ctx.tx, id, ctx.atIso, ctx.overrides)) {
    const toId = outgoingStatementId(edge, id);
    if (toId) await markIfChangedBlock(ctx, toId, changed);
  }
}

async function scanEntityBlockEdit(ctx: InvCtx, prev: Row, next: Row, id: string): Promise<void> {
  const blocks = ctx.getPolicy?.(next)?.groundingBlocks;
  if (!blocks?.length) return;
  const changed = await changedBlockFields(prev, next, blocks);
  if (!changed.size) return;
  await markAffectedStatements(ctx, id, changed);
  if (next["status"] === "active") ctx.staleCards.add(id);
}

async function scanStatementEdit(ctx: InvCtx, prevRow: Justification, next: Row, id: string): Promise<void> {
  const prev = bodyOf(prevRow);
  const wasApproved = prev["acceptance"] === "accepted" || Boolean(obj(prevRow.fact)["ownerApproval"]);
  if (!wasApproved) return;
  const [prevText, nextText] = [str(prev["text"]), str(next["text"])];
  if (prevText && nextText && (await fragmentTextDigest(prevText)) !== (await fragmentTextDigest(nextText))) {
    ctx.staleStatements.set(id, "statement_edited");
  }
}

async function scanRow(ctx: InvCtx, row: Justification, prev?: Justification): Promise<void> {
  if (kindOf(row) === "edge") {
    scanEdgeChange(ctx, row);
    return;
  }
  const v = bodyOf(row);
  const id = str(v["id"]);
  if (kindOf(row) !== "node" || !id) return;
  if (row.revokedAt) {
    await scanSourceRevoke(ctx, id);
    return;
  }
  if (!prev || prev.revokedAt) return;
  await (isStmt(v) ? scanStatementEdit(ctx, prev, v, id) : scanEntityBlockEdit(ctx, bodyOf(prev), v, id));
}

async function queueDependentCards(ctx: InvCtx, stmtId: string): Promise<void> {
  for (const edge of await liveIncidentEdges(ctx.tx, stmtId, ctx.atIso, ctx.overrides)) {
    const cardId = incomingCardId(edge, stmtId);
    if (cardId) ctx.staleCards.add(cardId);
  }
}

async function applyStatementInvalidations(
  ctx: InvCtx,
  changedRows: readonly Justification[],
  extra: Map<string, Justification>,
) {
  for (const [stmtId, reason] of ctx.staleStatements) {
    const stmtRow = await loadLiveNode(ctx.tx, stmtId, ctx.at, ctx.overrides);
    const alreadyWritten = Boolean(stmtRow && changedRows.some((r) => r.id === stmtRow.id));
    const already = changedRows.some((r) => r.id === stmtRow?.id && bodyOf(r)["acceptance"] === "needs-review");
    const updated =
      stmtRow && !already ? markStatementNeedsReview(stmtRow, reason, ctx.atIso, alreadyWritten) : undefined;
    if (updated) {
      extra.set(updated.id, updated);
      ctx.overrides.set(updated.id, updated);
    }
    await queueDependentCards(ctx, stmtId);
  }
}

async function applyCardInvalidations(
  ctx: InvCtx,
  changedRows: readonly Justification[],
  extra: Map<string, Justification>,
) {
  for (const cardId of ctx.staleCards) {
    const cardRow = await loadLiveNode(ctx.tx, cardId, ctx.at, ctx.overrides);
    const alreadyWritten = Boolean(cardRow && changedRows.some((r) => r.id === cardRow.id));
    const updated =
      cardRow && markCardNeedsReview(cardRow, ctx.getPolicy?.(bodyOf(cardRow)), ctx.atIso, alreadyWritten);
    if (updated) extra.set(updated.id, updated);
  }
}

export async function collectGroundingInvalidations(
  tx: GraphTransaction,
  changedRows: readonly Justification[],
  priorMap: ReadonlyMap<string, Justification>,
  getPolicy: ((node: Row) => InvalidationPolicy | undefined) | undefined,
  at: number,
): Promise<Justification[]> {
  if (!changedRows.length || !tx.liveEdges) return [];
  const ctx: InvCtx = {
    tx,
    at,
    atIso: new Date(at).toISOString(),
    overrides: new Map(changedRows.map((row) => [row.id, row])),
    staleStatements: new Map(),
    staleCards: new Set(),
    getPolicy,
  };
  for (const row of changedRows) await scanRow(ctx, row, priorMap.get(row.id));
  const extra = new Map<string, Justification>();
  await applyStatementInvalidations(ctx, changedRows, extra);
  await applyCardInvalidations(ctx, changedRows, extra);
  return [...extra.values()];
}
