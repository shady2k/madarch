import {
  graphRow,
  graphValue,
  type GraphRow,
  type GraphTransaction,
  type GraphValue,
  type Justification,
  type Scope,
} from "@madarch/contract-graph";
import { isVisible } from "./placement.ts";

export type Row = GraphRow;
export const graphArray = graphValue.array();
export const isGraphArray = (value: GraphValue | undefined): value is GraphValue[] => Array.isArray(value);
export type GroundableBlockKind = "field" | "step-list" | "text-list";
export type GroundableBlockRule = Readonly<{ field: string; kind: GroundableBlockKind; required?: boolean }>;
export type FragmentEntityRef = Readonly<{ targetId: string; surface: string; occurrence?: number }>;
export type FragmentEntry = Readonly<{ field: string; id: string; text: string; required: boolean }>;
export type FragmentContext = Readonly<{ entityId: string; field: string; id: string; digest: string }>;
export type VerifiedSource = Readonly<{
  kind: "file" | "external" | "decision" | "quote";
  sourceLocator: string;
  sourceDigest: string;
}>;
export type GroundBinding = VerifiedSource & Readonly<{ sourceId: string }>;

const isObject = (value: Justification["fact"]): value is object =>
  typeof value === "object" && value !== null && !Array.isArray(value);
export const obj = (value: Justification["fact"]): Row => (isGraphRow(value) ? value : {});
// Keep the original row: the fallback query compares object-valued predicates by identity.
function isGraphRow(value: Justification["fact"]): value is Row {
  return isObject(value) && graphRow.safeParse(value).success;
}
export const bodyOf = ({ fact }: Justification): Row => obj(isObject(fact) && "value" in fact ? fact.value : undefined);
export function kindOf({ fact }: Justification): string | undefined {
  return isObject(fact) && "kind" in fact && typeof fact.kind === "string" ? fact.kind : undefined;
}
export const isLive = (row: Justification, at: number): boolean => !row.revokedAt && isVisible(row, at);
export const isStmt = (value: Row): boolean => value["entityType"] === "statement";
export const str = (value: GraphValue | undefined): string => (typeof value === "string" ? value : "");
export const isHex64 = (value: GraphValue | undefined): value is string =>
  typeof value === "string" && /^[a-f\d]{64}$/i.test(value);
export const nonBlank = (value: GraphValue | undefined): value is string =>
  typeof value === "string" && value.trim().length > 0;

// Receipt keys also cover generic support facts; serialize them without normalizing their fields.
export function canonicalValue(value: Justification["fact"]): string {
  if (!value || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonicalValue).join(",")}]`;
  const entries: [string, Justification["fact"]][] = Object.entries(value);
  return `{${entries
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([key, item]) => `${JSON.stringify(key)}:${canonicalValue(item)}`)
    .join(",")}}`;
}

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

const isNonNegSafeInt = (v: GraphValue | undefined): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

function parseOneRef(item: GraphValue): FragmentEntityRef | undefined {
  const r = obj(item);
  const [targetId, surface, occ] = [r["targetId"], r["surface"], r["occurrence"]];
  if (!nonBlank(targetId) || !nonBlank(surface)) return undefined;
  if (occ !== undefined && !isNonNegSafeInt(occ)) return undefined;
  return {
    targetId: targetId.trim(),
    surface: surface.trim(),
    ...(occ !== undefined ? { occurrence: occ } : {}),
  };
}

function compareRefs(a: FragmentEntityRef, b: FragmentEntityRef): number {
  if (a.targetId !== b.targetId) return a.targetId.localeCompare(b.targetId);
  if (a.surface !== b.surface) return a.surface.localeCompare(b.surface);
  return (a.occurrence ?? -1) - (b.occurrence ?? -1);
}

function parseRefsArray(value: GraphValue | undefined): FragmentEntityRef[] | undefined {
  if (!isGraphArray(value)) return undefined;
  const out: FragmentEntityRef[] = [];
  for (const item of value) {
    const parsed = parseOneRef(item);
    if (!parsed) return undefined;
    out.push(parsed);
  }
  return out.sort(compareRefs);
}

/** Parses canonical fragmentRefs (JSON string or array). Returns undefined if raw is malformed. */
export function parseFragmentRefs(raw: GraphValue | undefined): readonly FragmentEntityRef[] | undefined {
  if (raw === undefined || raw === null || raw === "") return [];
  if (isGraphArray(raw)) return parseRefsArray(raw);
  if (typeof raw !== "string") return undefined;
  try {
    return parseRefsArray(graphArray.parse(JSON.parse(raw) as unknown));
  } catch {
    return undefined;
  }
}

/** Checks that the requested 0-based occurrence of surface exists in normalized fragment text. */
export function hasSurfaceOccurrence(text: string, surface: string, occurrence = 0): boolean {
  const needle = normalizeFragmentText(surface);
  if (!needle || occurrence < 0) return false;
  const hay = normalizeFragmentText(text);
  let from = 0;
  for (let i = 0; i <= occurrence; i += 1) {
    const idx = hay.indexOf(needle, from);
    if (idx < 0) return false;
    from = idx + needle.length;
  }
  return true;
}

/** Includes sorted entity refs in fragmentDigest when present; backwards-compatible when refs is empty. */
export function fragmentDigestWithRefs(raw: string, refs?: readonly FragmentEntityRef[]): Promise<string> {
  const text = normalizeFragmentText(raw);
  if (!refs?.length) return sha256Hex(text);
  const canonical = refs.map((r) => ({
    targetId: r.targetId,
    surface: normalizeFragmentText(r.surface),
    ...(r.occurrence !== undefined ? { occurrence: r.occurrence } : {}),
  }));
  canonical.sort(compareRefs);
  return sha256Hex(canonicalValue({ text, refs: canonical }));
}

export const isPublishedEntity = (value: Row): boolean =>
  value["entityType"] === "adr" ? value["status"] === "accepted" : value["status"] === "active";

export const isDelegatedAudit = (audit: NonNullable<Scope["audit"]>): boolean =>
  Boolean(audit.runId || audit.issuedBy || audit.causedBy || audit.effectivePrincipal.scope.allowedOperations);

const AUTOMATION_ACTOR_KINDS = new Set(["agent", "automation", "system"]);
const AUTOMATION_VIAS = new Set(["cli", "mcp", "webhook"]);

export function isAutomationScope(scope: Scope): boolean {
  const audit = scope.audit;
  if (!audit || isDelegatedAudit(audit) || AUTOMATION_ACTOR_KINDS.has(audit.actor.kind)) return true;
  return AUTOMATION_VIAS.has(audit.via) || audit.via.startsWith("automation:");
}

const TRUSTED_IMPORT_ACTORS = new Set(["user", "system"]);
const isTrustedImportAudit = (audit: NonNullable<Scope["audit"]>): boolean =>
  TRUSTED_IMPORT_ACTORS.has(audit.actor.kind) &&
  !AUTOMATION_VIAS.has(audit.via) &&
  !audit.via.startsWith("automation:");

export function isTrustedDeterministicImport(scope: Scope, value: Row): boolean {
  if (!scope.audit || scope.trustedDeterministicImport !== true) return false;
  return (
    isTrustedImportAudit(scope.audit) &&
    value["fillMode"] === "deterministic" &&
    !isStmt(value) &&
    validSourceEvidence(obj(value["evidence"]))
  );
}

export function authorizedOwner(scope: Scope): boolean {
  const audit = scope.audit;
  return Boolean(
    audit &&
    !isAutomationScope(scope) &&
    audit.actor.kind === "user" &&
    audit.effectivePrincipal.scope.permissions.includes("workspace.owner"),
  );
}

function mapListValue<T>(value: GraphValue | undefined, project: (item: string | Row, index: number) => T): T[] {
  let items = value;
  if (typeof value === "string") {
    try {
      items = graphArray.parse(JSON.parse(value) as unknown);
    } catch {
      return [];
    }
  }
  return isGraphArray(items)
    ? items.map((item, index) => project(typeof item === "string" ? item : obj(item), index))
    : [];
}

function stepFragments(field: string, value: GraphValue | undefined): FragmentEntry[] {
  return mapListValue(value, (raw, index) => {
    const item = obj(raw);
    const id = nonBlank(item["id"]) ? item["id"] : `item-${String(index)}`;
    const parts = [item["label"], item["note"]].filter(nonBlank);
    return { field, id, text: parts.join(" — "), required: true };
  });
}

function textListEntry(field: string, item: string | Row, index: number): FragmentEntry | undefined {
  if (typeof item === "string") {
    return item.trim() ? { field, id: `item-${String(index)}`, text: item, required: true } : undefined;
  }
  const id = nonBlank(item["id"]) ? item["id"] : `item-${String(index)}`;
  const text = nonBlank(item["text"]) ? item["text"] : nonBlank(item["label"]) ? item["label"] : "";
  return text ? { field, id, text, required: true } : undefined;
}

function textListFragments(field: string, value: GraphValue | undefined): FragmentEntry[] {
  return mapListValue(value, (item, index) => textListEntry(field, item, index)).filter((entry) => entry !== undefined);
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

export const fileSourceLocator = (evidence: Row): string =>
  `file:${str(evidence["source"])}|${str(evidence["path"])}|${str(evidence["commitSha"])}|${String(Number(evidence["lineStart"]))}-${String(Number(evidence["lineEnd"]))}`;

export const decisionSourceLocator = (source: Row): string =>
  `decision:${str(source["id"])}@${String(Number(source["version"]))}`;

const externalSourceLocator = (url: string): string => `external:${new URL(url).href}`;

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

const fileEvidenceKeys = ["source", "path", "commitSha", "lineStart", "lineEnd"];
const externalEvidenceKeys = ["url", "quote"];
type SourceKind = Exclude<VerifiedSource["kind"], "quote">;
const hasAnyKey = (ev: Row, keys: readonly string[]) => keys.some((key) => ev[key] !== undefined && ev[key] !== null);

function readSourceKind(evidence: Row): SourceKind | "invalid" | undefined {
  const kind = evidence["sourceKind"];
  if (kind == null) return undefined;
  return kind === "file" || kind === "external" || kind === "decision" ? kind : "invalid";
}

function sourceEvidenceKind(evidence: Row): SourceKind | "invalid" | undefined {
  const kind = readSourceKind(evidence);
  const hasFile = hasAnyKey(evidence, fileEvidenceKeys);
  const hasExternal = hasAnyKey(evidence, externalEvidenceKeys);
  if (hasFile && hasExternal) return "invalid";
  if (kind === undefined || kind === "invalid") return kind;
  const conflicts = { file: hasExternal, external: hasFile, decision: hasFile || hasExternal };
  return conflicts[kind] ? "invalid" : kind;
}

/** Rejects grounded-in edges with an invalid kind or fields from incompatible source variants. */
export function hasMixedSourceEvidence(evidence: Row): boolean {
  return sourceEvidenceKind(evidence) === "invalid";
}

function matchesEvidenceVariant(evidence: Row, expected: SourceKind): boolean {
  const kind = sourceEvidenceKind(evidence);
  return kind === undefined || kind === expected;
}

const isFileLikeType = (source: Row): boolean => source["entityType"] === "document" || source["entityType"] === "note";
const isHumanCreatedRow = (fact: Row, source: Row): boolean =>
  fact["ownerCreated"] === true && source["fillMode"] !== "agent" && source["authorKind"] !== "agent";
const hasMatchingOwnerApproval = async (fact: Row, source: Row): Promise<boolean> => {
  const approval = obj(fact["ownerApproval"]);
  const saved = approval["textDigest"];
  if (typeof source["version"] !== "number" || approval["version"] !== source["version"] || !isHex64(saved)) {
    return false;
  }
  return saved.toLowerCase() === (await fragmentTextDigest(decisionText(source)));
};

async function isTrustedFileLikeSource(sourceRow: Justification, source: Row): Promise<boolean> {
  if (source["fillMode"] === "deterministic") return true;
  if (!isFileLikeType(source)) return false;
  const fact = obj(sourceRow.fact);
  return isHumanCreatedRow(fact, source) || (await hasMatchingOwnerApproval(fact, source));
}

async function sourceFragments(sourceRow: Justification, evidence: Row): Promise<(string | undefined)[]> {
  const source = bodyOf(sourceRow);
  const sourceEvidence = obj(source["evidence"]);
  if (!(await isTrustedFileLikeSource(sourceRow, source)) || !sameLocator(evidence, sourceEvidence)) return [];
  const offset = source["sourceLineStart"] ?? sourceEvidence["lineStart"];
  const { lineStart, lineEnd } = evidence;
  if (![offset, lineStart, lineEnd].every(Number.isSafeInteger)) return [];
  const start = Number(lineStart) - Number(offset);
  const end = Number(lineEnd) - Number(offset);
  return [source["content"], source["code"], source["body"], source["text"]].map((text) =>
    typeof text === "string" ? lineSlice(text, start, end) : undefined,
  );
}

function isHttpUrl(value: GraphValue | undefined): value is string {
  if (!nonBlank(value)) return false;
  try {
    const u = new URL(value);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

const externalTypes = new Set(["document", "research", "note", "external-system"]);
// Step 1 forbids statement -> statement grounding chains to avoid transitive cascades.
const acceptedDecision = (value: Row) => value["entityType"] === "adr" && value["status"] === "accepted";

export const decisionText = (value: Row): string =>
  nonBlank(value["text"]) ? value["text"] : nonBlank(value["decision"]) ? value["decision"] : str(value["title"]);

const isPureDecisionEvidence = (evidence?: Row): boolean =>
  !evidence ||
  (matchesEvidenceVariant(evidence, "decision") &&
    !hasAnyKey(evidence, fileEvidenceKeys) &&
    !hasAnyKey(evidence, externalEvidenceKeys));

export async function verifyDecisionSource(
  sourceRow: Justification | undefined,
  evidence?: Row,
): Promise<VerifiedSource | undefined> {
  if (!sourceRow || !isPureDecisionEvidence(evidence)) return undefined;
  const value = bodyOf(sourceRow);
  if (!acceptedDecision(value) || !(await hasMatchingOwnerApproval(obj(sourceRow.fact), value))) return undefined;
  const currentDigest = await fragmentTextDigest(decisionText(value));
  return { kind: "decision", sourceLocator: decisionSourceLocator(value), sourceDigest: currentDigest };
}

function readExternalPayload(evidence: Row) {
  const { url, quote, digest } = evidence;
  return isHttpUrl(url) && nonBlank(quote) && isHex64(digest) ? { url, quote, digest } : undefined;
}

/** Self-signed external URL+quote is never auto-trusted for AI writes; only explicit human review may accept it. */
export async function verifyHumanExternalSource(source: Row, evidence: Row): Promise<VerifiedSource | undefined> {
  if (!externalTypes.has(str(source["entityType"])) || !matchesEvidenceVariant(evidence, "external")) return undefined;
  if (hasAnyKey(evidence, fileEvidenceKeys)) return undefined;
  const payload = readExternalPayload(evidence);
  if (!payload) return undefined;
  const digest = await fragmentTextDigest(payload.quote);
  if (digest !== payload.digest.toLowerCase()) return undefined;
  return { kind: "external", sourceLocator: externalSourceLocator(payload.url), sourceDigest: digest };
}

function fileEvidenceDigest(evidence: Row): string | undefined {
  const digest = evidence["digest"];
  if (!matchesEvidenceVariant(evidence, "file") || hasAnyKey(evidence, externalEvidenceKeys) || !isHex64(digest))
    return undefined;
  return digest.toLowerCase();
}

async function verifyFileSource(sourceRow: Justification, evidence: Row): Promise<VerifiedSource | undefined> {
  const target = fileEvidenceDigest(evidence);
  if (target === undefined) return undefined;
  for (const fragment of await sourceFragments(sourceRow, evidence)) {
    if (!fragment?.trim()) continue;
    const rawHex = await sha256Hex(fragment);
    const normHex = await fragmentTextDigest(fragment);
    if (rawHex === target || normHex === target) {
      return { kind: "file", sourceLocator: fileSourceLocator(evidence), sourceDigest: rawHex };
    }
  }
  return undefined;
}

/** A quote is an immutable report, not verified provenance until an owner approves its use. */
export async function quoteBinding(sourceRow: Justification): Promise<VerifiedSource | undefined> {
  const quote = bodyOf(sourceRow);
  if (quote["entityType"] !== "quote" || !nonBlank(quote["id"]) || !nonBlank(quote["text"])) return undefined;
  return { kind: "quote", sourceLocator: `quote:${quote["id"]}`, sourceDigest: await sha256Hex(quote["text"]) };
}

export async function verifySourceRow(sourceRow: Justification, evidence: Row): Promise<VerifiedSource | undefined> {
  if (hasMixedSourceEvidence(evidence)) return undefined;
  return (await verifyFileSource(sourceRow, evidence)) ?? (await verifyDecisionSource(sourceRow, evidence));
}

export async function verifySourceForApproval(
  sourceRow: Justification,
  evidence: Row,
): Promise<VerifiedSource | undefined> {
  if (hasMixedSourceEvidence(evidence)) return undefined;
  const source = bodyOf(sourceRow);
  return (
    (await verifyFileSource(sourceRow, evidence)) ??
    (await verifyDecisionSource(sourceRow, evidence)) ??
    (await verifyHumanExternalSource(source, evidence))
  );
}

export function statementMatchesFragment(statement: Row, frag: FragmentEntry): boolean {
  if (!isStmt(statement) || statement["fragmentField"] !== frag.field) return false;
  const storedId = statement["fragmentId"] ?? statement["fragmentStepId"];
  return storedId == null ? frag.id === frag.field : storedId === frag.id;
}

export async function fragmentDigestMatches(statement: Row, frag: FragmentEntry): Promise<boolean> {
  const digest = statement["fragmentDigest"];
  const refs = parseFragmentRefs(statement["fragmentRefs"]);
  if (!isHex64(digest) || !refs) return false;
  return digest.toLowerCase() === (await fragmentDigestWithRefs(frag.text, refs));
}

export interface InvalidationPolicy {
  readonly groundingBlocks?: readonly GroundableBlockRule[];
  readonly supportsNeedsReview?: boolean;
  readonly reviewStatusField?: string;
  readonly published?: boolean;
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
  const { ownerApproval, ...fact } = obj(row.fact);
  if (value["acceptance"] === "needs-review" && value["freshness"] === "stale" && !ownerApproval) return undefined;
  const nextValue = {
    ...value,
    acceptance: "needs-review",
    freshness: "stale",
    staleReason: reason,
    version: keepVersion ? value["version"] : bumpedVersion(value),
    updatedAt: atIso,
  };
  return { id: row.id, fact: { ...fact, value: nextValue }, validFrom: row.validFrom };
}

const cardIsPublished = (policy: InvalidationPolicy | undefined, value: Row, statusField = "status"): boolean =>
  policy?.published ?? value[statusField] === "active";

function markCardNeedsReview(
  row: Justification,
  policy: InvalidationPolicy | undefined,
  atIso: string,
  keepVersion = false,
): Justification | undefined {
  const value = bodyOf(row);
  const statusField = policy?.reviewStatusField ?? "status";
  if (!policy?.supportsNeedsReview || !cardIsPublished(policy, value, statusField)) return undefined;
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
    if (v["toId"] !== sourceId || typeof v["fromId"] !== "string") continue;
    if (v["relationType"] === "grounded-in") ctx.staleStatements.set(v["fromId"], "source_revoked");
    else if (v["relationType"] === "about") ctx.staleStatements.set(v["fromId"], "reference_revoked");
  }
}

function scanEdgeRemoval(ctx: InvCtx, v: Row): void {
  if (v["relationType"] === "grounded-in" && typeof v["fromId"] === "string") {
    ctx.staleStatements.set(v["fromId"], "grounding_unlinked");
  } else if (v["relationType"] === "has-statement" && typeof v["fromId"] === "string") {
    ctx.staleCards.add(v["fromId"]);
  }
}

function groundEdgeModified(prev: Row, next: Row): boolean {
  return prev["toId"] !== next["toId"] || canonicalValue(prev["evidence"]) !== canonicalValue(next["evidence"]);
}

function scanEdgeChange(ctx: InvCtx, row: Justification, prev?: Justification): void {
  const v = bodyOf(row);
  if (row.revokedAt || v["active"] === false) {
    scanEdgeRemoval(ctx, v);
    return;
  }
  if (!prev || prev.revokedAt || v["relationType"] !== "grounded-in" || typeof v["fromId"] !== "string") return;
  if (groundEdgeModified(bodyOf(prev), v)) ctx.staleStatements.set(v["fromId"], "grounding_changed");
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
  const nextPolicy = ctx.getPolicy?.(next);
  const blocks = nextPolicy?.groundingBlocks;
  if (!blocks?.length) return;
  const changed = await changedBlockFields(prev, next, blocks);
  if (!changed.size) return;
  await markAffectedStatements(ctx, id, changed);
  if (cardIsPublished(nextPolicy, next)) ctx.staleCards.add(id);
}

const sourceContentKeys = ["content", "code", "body", "text", "decision", "title", "evidence", "sourceLineStart"];

function sourceContentChanged(prev: Row, next: Row): boolean {
  if (prev["status"] !== next["status"]) return true;
  return sourceContentKeys.some((key) => canonicalValue(prev[key]) !== canonicalValue(next[key]));
}

const editReason = (pv: Row, nv: Row): string =>
  pv["entityType"] === "adr" || nv["entityType"] === "adr" ? "decision_changed" : "source_changed";

function recordEditedSourceEdge(
  ctx: InvCtx,
  edge: Justification,
  sourceId: string,
  reason: string,
  becameUnpublished: boolean,
): void {
  const ev = bodyOf(edge);
  if (ev["toId"] !== sourceId || typeof ev["fromId"] !== "string") return;
  if (ev["relationType"] === "grounded-in") ctx.staleStatements.set(ev["fromId"], reason);
  else if (becameUnpublished && ev["relationType"] === "about")
    ctx.staleStatements.set(ev["fromId"], "reference_unpublished");
}

const isRowPublished = (ctx: InvCtx, value: Row): boolean =>
  ctx.getPolicy?.(value)?.published ?? isPublishedEntity(value);

async function scanSourceEdit(ctx: InvCtx, prev: Justification, next: Justification, sourceId: string): Promise<void> {
  const [pv, nv] = [bodyOf(prev), bodyOf(next)];
  if (!sourceContentChanged(pv, nv)) return;
  const [reason, becameUnpublished] = [editReason(pv, nv), isRowPublished(ctx, pv) && !isRowPublished(ctx, nv)];
  for (const edge of await liveIncidentEdges(ctx.tx, sourceId, ctx.atIso, ctx.overrides)) {
    recordEditedSourceEdge(ctx, edge, sourceId, reason, becameUnpublished);
  }
}

const fragmentAnchorKeys = ["fragmentField", "fragmentId", "fragmentStepId", "fragmentDigest", "fragmentRefs"];
const anchorChanged = (prev: Row, next: Row): boolean =>
  fragmentAnchorKeys.some((key) => canonicalValue(prev[key]) !== canonicalValue(next[key]));
const becameStaleOrRejected = (prev: Row, next: Row): boolean =>
  (prev["freshness"] !== "stale" && next["freshness"] === "stale") ||
  (prev["acceptance"] !== "rejected" && next["acceptance"] === "rejected") ||
  (prev["acceptance"] !== "needs-review" && next["acceptance"] === "needs-review");

const wasApprovedRow = (row: Justification, value: Row): boolean =>
  value["acceptance"] === "accepted" || Boolean(obj(row.fact)["ownerApproval"]);

async function textDigestChanged(prev: Row, next: Row): Promise<boolean> {
  const [prevText, nextText] = [str(prev["text"]), str(next["text"])];
  return Boolean(prevText && nextText && (await fragmentTextDigest(prevText)) !== (await fragmentTextDigest(nextText)));
}

async function scanStatementEdit(ctx: InvCtx, prevRow: Justification, next: Row, id: string): Promise<void> {
  const prev = bodyOf(prevRow);
  if (anchorChanged(prev, next)) {
    ctx.staleStatements.set(id, "statement_edited");
    return;
  }
  const wasApproved = wasApprovedRow(prevRow, prev);
  if (becameStaleOrRejected(prev, next)) {
    await queueDependentCards(ctx, id);
    if (wasApproved) ctx.staleStatements.set(id, "statement_edited");
    return;
  }
  if (wasApproved && (await textDigestChanged(prev, next))) ctx.staleStatements.set(id, "statement_edited");
}

async function scanRow(ctx: InvCtx, row: Justification, prev?: Justification): Promise<void> {
  if (kindOf(row) === "edge") {
    scanEdgeChange(ctx, row, prev);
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
  await scanSourceEdit(ctx, prev, row, id);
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
    const already = changedRows.some(
      (r) => r.id === stmtRow?.id && bodyOf(r)["acceptance"] === "needs-review" && !obj(r.fact)["ownerApproval"],
    );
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

const DERIVED_ABOUT_SOURCE = "fragmentRefs";
const derivedAboutEdgeId = (stmtId: string, targetId: string) => `about:${stmtId}:${targetId}`;

const isRemovingAboutEdge = (row: Justification): boolean => {
  const v = bodyOf(row);
  return kindOf(row) === "edge" && v["relationType"] === "about" && (Boolean(row.revokedAt) || v["active"] === false);
};

async function aboutEdgeRemovalGap(
  tx: GraphTransaction,
  row: Justification,
  at: number,
  overrides: ReadonlyMap<string, Justification>,
) {
  const v = bodyOf(row);
  const [fromId, toId] = [v["fromId"], v["toId"]];
  if (typeof fromId !== "string" || typeof toId !== "string") return undefined;
  const stmtRow = await loadLiveNode(tx, fromId, at, overrides);
  if (!stmtRow || !isStmt(bodyOf(stmtRow))) return undefined;
  const refs = parseFragmentRefs(bodyOf(stmtRow)["fragmentRefs"]);
  if (!refs?.some((r) => r.targetId === toId)) return undefined;
  return {
    code: "missing_relation" as const,
    entityId: fromId,
    field: "about",
    fix: `Remove "${toId}" from statement.fragmentRefs before unlinking its about edge.`,
  };
}

/** Forbids unlinking or revoking an about edge still referenced by live statement.fragmentRefs. */
export async function validateAboutEdgeLocks(tx: GraphTransaction, changedRows: readonly Justification[], at: number) {
  const gaps = [];
  if (!changedRows.length) return [];
  const overrides = new Map(changedRows.map((row) => [row.id, row]));
  for (const row of changedRows) {
    if (!isRemovingAboutEdge(row)) continue;
    const gap = await aboutEdgeRemovalGap(tx, row, at, overrides);
    if (gap) gaps.push(gap);
  }
  return gaps;
}

const isAboutEdgeFor = (edge: Justification, stmtId: string): boolean => {
  const v = bodyOf(edge);
  return kindOf(edge) === "edge" && v["relationType"] === "about" && v["fromId"] === stmtId;
};

const makeDerivedAboutEdge = (stmtId: string, targetId: string, validFrom: string, atIso: string): Justification => {
  const id = derivedAboutEdgeId(stmtId, targetId);
  return {
    id: `edge:${id}`,
    validFrom,
    fact: {
      kind: "edge",
      value: {
        id,
        fromId: stmtId,
        toId: targetId,
        relationType: "about",
        active: true,
        derivedFrom: DERIVED_ABOUT_SOURCE,
        updatedAt: atIso,
      },
    },
  };
};

function addMissingAboutEdges(
  stmtRow: Justification,
  stmtId: string,
  desired: ReadonlySet<string>,
  existingLive: ReadonlySet<string>,
  atIso: string,
  out: Map<string, Justification>,
): void {
  for (const targetId of desired) {
    if (existingLive.has(targetId)) continue;
    const edge = makeDerivedAboutEdge(stmtId, targetId, stmtRow.validFrom, atIso);
    out.set(edge.id, edge);
  }
}

function pruneStaleDerivedAboutEdges(
  incident: readonly Justification[],
  stmtId: string,
  desired: ReadonlySet<string>,
  atIso: string,
  out: Map<string, Justification>,
): void {
  for (const edge of incident) {
    const ev = bodyOf(edge);
    if (!isAboutEdgeFor(edge, stmtId) || ev["derivedFrom"] !== DERIVED_ABOUT_SOURCE) continue;
    if (desired.has(str(ev["toId"]))) continue;
    out.set(edge.id, {
      id: edge.id,
      validFrom: edge.validFrom,
      fact: { kind: "edge", value: { ...ev, active: false, updatedAt: atIso } },
    });
  }
}

async function syncSingleStatementAboutEdges(
  tx: GraphTransaction,
  stmtRow: Justification,
  atIso: string,
  overrides: ReadonlyMap<string, Justification>,
  out: Map<string, Justification>,
): Promise<void> {
  const stmtId = str(bodyOf(stmtRow)["id"]);
  const refs = parseFragmentRefs(bodyOf(stmtRow)["fragmentRefs"]);
  if (!stmtId || !refs) return;
  const desired = new Set(refs.map((r) => r.targetId));
  const incident = await liveIncidentEdges(tx, stmtId, atIso, overrides);
  const existingLive = new Set(incident.filter((e) => isAboutEdgeFor(e, stmtId)).map((e) => str(bodyOf(e)["toId"])));
  addMissingAboutEdges(stmtRow, stmtId, desired, existingLive, atIso, out);
  pruneStaleDerivedAboutEdges(incident, stmtId, desired, atIso, out);
}

/** Atomically maintains derived `about` index edges matching `statement.fragmentRefs` in the same transaction. */
export async function syncFragmentRefAboutEdges(
  tx: GraphTransaction,
  changedRows: readonly Justification[],
  at: number,
): Promise<Justification[]> {
  if (!changedRows.length || !tx.liveEdges) return [];
  const atIso = new Date(at).toISOString();
  const overrides = new Map(changedRows.map((row) => [row.id, row]));
  const out = new Map<string, Justification>();
  for (const row of changedRows) {
    if (kindOf(row) !== "node" || row.revokedAt || !isStmt(bodyOf(row))) continue;
    await syncSingleStatementAboutEdges(tx, row, atIso, overrides, out);
  }
  return [...out.values()];
}

function edgeEndpointMatch(val: Row, endpoints: ReadonlySet<string>): boolean {
  const fromId = val["fromId"];
  const toId = val["toId"];
  return (typeof fromId === "string" && endpoints.has(fromId)) || (typeof toId === "string" && endpoints.has(toId));
}
export function filterEdgeVersions<T extends { readonly fact: unknown }>(
  rows: readonly T[],
  endpoints: readonly string[],
): T[] {
  if (!endpoints.length) return [];
  const epSet = new Set(endpoints);
  const candidateIds = new Set<string>();
  for (const row of rows) {
    const fact = obj(row.fact);
    const val = obj(fact["value"]);
    const id = val["id"];
    if (fact["kind"] === "edge" && typeof id === "string" && edgeEndpointMatch(val, epSet)) candidateIds.add(id);
  }
  return rows.filter((row) => {
    const fact = obj(row.fact);
    const id = obj(fact["value"])["id"];
    return fact["kind"] === "edge" && typeof id === "string" && candidateIds.has(id);
  });
}
