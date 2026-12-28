import type {
  FillAgentCitation,
  FillAgentFact,
  FillAgentParseResult,
  FillAgentProposal,
  FillEntityIntent,
  FillOwnerRef,
} from "@madarch/contract-fill";

export const MAX_PROPOSALS_PER_TURN = 32;
export const MAX_PROPOSALS_TOTAL = 128;
export const MAX_CITATION_LINES = 100;

export type Row = Readonly<Record<string, unknown>>;
const STATUS_SET = new Set<string>(["continue", "complete", "partial"]);

const isRecord = (value: unknown): value is Row => value !== null && typeof value === "object" && !Array.isArray(value);
export const record = (value: unknown): Row => (isRecord(value) ? value : {});
export const nonempty = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
export const positiveInt = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 1;

const optStr = (value: unknown): boolean => value === undefined || nonempty(value);
const optRec = (value: unknown): boolean => value === undefined || isRecord(value);

function isOwnerRef(value: unknown): value is FillOwnerRef {
  return isRecord(value) && nonempty(value.ref) && nonempty(value.kind) && isRecord(value.where);
}

export function parseResponse(text: string): FillAgentParseResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch {
    return { ok: false, error: "response must be valid JSON" };
  }
  if (!isRecord(raw)) return { ok: false, error: "response must be a JSON object" };
  if (Object.hasOwn(raw, "tokens")) return { ok: false, error: "response must not include tokens" };
  if (!Array.isArray(raw.proposals)) return { ok: false, error: "proposals must be an array" };
  if (typeof raw.status !== "string" || !STATUS_SET.has(raw.status)) {
    return { ok: false, error: "status must be continue, complete, or partial" };
  }
  if (raw.handoff !== undefined && typeof raw.handoff !== "string") {
    return { ok: false, error: "handoff must be a string" };
  }
  if (raw.completedKinds !== undefined && (!Array.isArray(raw.completedKinds) || !raw.completedKinds.every(nonempty))) {
    return { ok: false, error: "completedKinds must be an array of non-empty strings" };
  }
  const handoff = typeof raw.handoff === "string" && raw.handoff.trim() ? raw.handoff.trim() : undefined;
  const completedKinds = Array.isArray(raw.completedKinds)
    ? (raw.completedKinds as string[]).map((k) => k.trim())
    : undefined;
  return {
    ok: true,
    status: raw.status as "continue" | "complete" | "partial",
    proposals: raw.proposals as readonly unknown[],
    ...(handoff ? { handoff } : {}),
    ...(completedKinds !== undefined ? { completedKinds } : {}),
  };
}

function parseCitation(raw: unknown): FillAgentCitation | undefined {
  if (!isRecord(raw) || !nonempty(raw.id) || !positiveInt(raw.lineStart) || !positiveInt(raw.lineEnd)) return undefined;
  if (raw.lineEnd < raw.lineStart || raw.lineEnd - raw.lineStart >= MAX_CITATION_LINES) return undefined;
  return { id: raw.id, lineStart: raw.lineStart, lineEnd: raw.lineEnd };
}

function isRequiredRelations(value: unknown): value is NonNullable<FillEntityIntent["requiredRelations"]> {
  return (
    isRecord(value) &&
    Object.values(value).every((refs) => Array.isArray(refs) && refs.length > 0 && refs.every(isOwnerRef))
  );
}
function pickEntityExtras(
  raw: Row,
): Pick<FillEntityIntent, "ownerRef" | "ownerKind" | "ownerWhere" | "requiredRelations"> | undefined {
  if (!optStr(raw.ownerRef) || !optStr(raw.ownerKind) || !optRec(raw.ownerWhere)) return undefined;
  const requiredRelations = raw.requiredRelations;
  if (requiredRelations !== undefined && !isRequiredRelations(requiredRelations)) return undefined;
  return {
    ...(requiredRelations === undefined ? {} : { requiredRelations }),
    ...(raw.ownerRef === undefined ? {} : { ownerRef: raw.ownerRef as string }),
    ...(raw.ownerKind === undefined ? {} : { ownerKind: raw.ownerKind as string }),
    ...(raw.ownerWhere === undefined ? {} : { ownerWhere: raw.ownerWhere as Row }),
  };
}

function parseEntityFact(raw: Row, allowed: ReadonlySet<string>): FillAgentFact | undefined {
  if (!nonempty(raw.ref) || !nonempty(raw.entityKind) || !allowed.has(raw.entityKind) || !isRecord(raw.fields)) {
    return undefined;
  }
  const extras = pickEntityExtras(raw);
  return extras
    ? { intent: "entity", ref: raw.ref, entityKind: raw.entityKind, fields: raw.fields, ...extras }
    : undefined;
}

const optOwner = (value: unknown): boolean => value === undefined || isOwnerRef(value);
const validEndpoint = (raw: Row, prefix: "from" | "to", allowed: ReadonlySet<string>): boolean =>
  nonempty(raw[`${prefix}Ref`]) &&
  nonempty(raw[`${prefix}Kind`]) &&
  allowed.has(raw[`${prefix}Kind`] as string) &&
  optRec(raw[`${prefix}Where`]) &&
  optOwner(raw[`${prefix}Owner`]);

function pickRelationExtras(raw: Row) {
  return {
    ...(raw.fromWhere === undefined ? {} : { fromWhere: raw.fromWhere as Row }),
    ...(raw.fromOwner === undefined ? {} : { fromOwner: raw.fromOwner as FillOwnerRef }),
    ...(raw.toWhere === undefined ? {} : { toWhere: raw.toWhere as Row }),
    ...(raw.toOwner === undefined ? {} : { toOwner: raw.toOwner as FillOwnerRef }),
    ...(raw.note === undefined ? {} : { note: raw.note as string }),
  };
}

function parseRelationFact(raw: Row, allowed: ReadonlySet<string>): FillAgentFact | undefined {
  if (!nonempty(raw.relationType) || !validEndpoint(raw, "from", allowed) || !validEndpoint(raw, "to", allowed)) {
    return undefined;
  }
  if (raw.note !== undefined && typeof raw.note !== "string") return undefined;
  return {
    intent: "relation",
    relationType: raw.relationType,
    fromRef: raw.fromRef as string,
    fromKind: raw.fromKind as string,
    toRef: raw.toRef as string,
    toKind: raw.toKind as string,
    ...pickRelationExtras(raw),
  };
}

export function parseProposal(raw: unknown, allowedKinds: ReadonlySet<string>): FillAgentProposal | undefined {
  if (!isRecord(raw) || !isRecord(raw.fact)) return undefined;
  const citation = parseCitation(raw.citation);
  if (!citation) return undefined;
  const fact =
    raw.fact.intent === "entity"
      ? parseEntityFact(raw.fact, allowedKinds)
      : raw.fact.intent === "relation"
        ? parseRelationFact(raw.fact, allowedKinds)
        : undefined;
  return fact ? { fact, citation } : undefined;
}
