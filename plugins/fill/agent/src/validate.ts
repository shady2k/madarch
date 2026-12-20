import type { FillEntityIntent, FillOwnerRef, FillRelationIntent } from "@madarch/contract-fill";

const readNames = ["graph.schema", "graph.search", "graph.show", "graph.text"] as const;
export const MAX_PROPOSALS_PER_TURN = 32;
export const MAX_PROPOSALS_TOTAL = 128;
export const MAX_CITATION_LINES = 100;

export type Row = Readonly<Record<string, unknown>>;
export type ReadName = (typeof readNames)[number];
export type TurnStatus = "continue" | "complete" | "partial";
type Citation = { readonly id: string; readonly lineStart: number; readonly lineEnd: number };
type Fact = Omit<FillEntityIntent, "evidence" | "validFrom"> | Omit<FillRelationIntent, "evidence" | "validFrom">;
export type Proposal = { readonly fact: Fact; readonly citation: Citation };
export type ReadTurn = { readonly tokens: number; readonly read: { readonly name: ReadName; readonly input: unknown } };
export type SubmitTurn = {
  readonly tokens: number;
  readonly proposals: readonly Proposal[];
  readonly status: TurnStatus;
};
export type Turn = ReadTurn | SubmitTurn;
type TurnResult = { readonly ok: true; readonly turn: Turn } | { readonly ok: false; readonly error: string };

const READ_SET = new Set<string>(readNames);
const STATUS_SET = new Set<string>(["continue", "complete", "partial"]);

const isRecord = (value: unknown): value is Row => value !== null && typeof value === "object" && !Array.isArray(value);
export const record = (value: unknown): Row => (isRecord(value) ? value : {});
export const nonempty = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
export const positiveInt = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 1;

const optStr = (value: unknown): boolean => value === undefined || nonempty(value);
const optRec = (value: unknown): boolean => value === undefined || isRecord(value);
const fail = (error: string): TurnResult => ({ ok: false, error });

function isOwnerRef(value: unknown): value is FillOwnerRef {
  return isRecord(value) && nonempty(value.ref) && nonempty(value.kind) && isRecord(value.where);
}

function parseReadTurn(raw: Row, tokens: number): TurnResult {
  if (Object.hasOwn(raw, "proposals") || Object.hasOwn(raw, "status"))
    return fail("read turn must not include proposals or status");
  if (!isRecord(raw.read) || typeof raw.read.name !== "string" || !READ_SET.has(raw.read.name))
    return fail("read must specify an allowed graph read operation");
  if (!Object.hasOwn(raw.read, "input")) return fail("read turn must include input");
  return { ok: true, turn: { tokens, read: { name: raw.read.name as ReadName, input: raw.read.input } } };
}

function parseSubmitTurn(raw: Row, tokens: number): TurnResult {
  if (!Array.isArray(raw.proposals)) return fail("proposals must be an array");
  if (typeof raw.status !== "string" || !STATUS_SET.has(raw.status))
    return fail("status must be continue, complete, or partial");
  return {
    ok: true,
    turn: { tokens, proposals: raw.proposals as readonly Proposal[], status: raw.status as TurnStatus },
  };
}

export function parseTurn(raw: unknown): TurnResult {
  if (!isRecord(raw)) return fail("turn must be a JSON object");
  if (!positiveInt(raw.tokens)) return fail("tokens must be a positive safe integer");
  if (Object.hasOwn(raw, "read")) return parseReadTurn(raw, raw.tokens);
  if (Object.hasOwn(raw, "proposals") || Object.hasOwn(raw, "status")) return parseSubmitTurn(raw, raw.tokens);
  return fail("turn must include either read or proposals with status");
}

function parseCitation(raw: unknown): Citation | undefined {
  if (!isRecord(raw) || !nonempty(raw.id) || !positiveInt(raw.lineStart) || !positiveInt(raw.lineEnd)) return undefined;
  if (raw.lineEnd < raw.lineStart || raw.lineEnd - raw.lineStart >= MAX_CITATION_LINES) return undefined;
  return { id: raw.id, lineStart: raw.lineStart, lineEnd: raw.lineEnd };
}

function pickEntityExtras(raw: Row): Pick<FillEntityIntent, "ownerRef" | "ownerKind" | "ownerWhere"> | undefined {
  if (!optStr(raw.ownerRef) || !optStr(raw.ownerKind) || !optRec(raw.ownerWhere)) return undefined;
  return {
    ...(raw.ownerRef === undefined ? {} : { ownerRef: raw.ownerRef as string }),
    ...(raw.ownerKind === undefined ? {} : { ownerKind: raw.ownerKind as string }),
    ...(raw.ownerWhere === undefined ? {} : { ownerWhere: raw.ownerWhere as Row }),
  };
}

function parseEntityFact(raw: Row, accepts: (kind: string) => boolean): Fact | undefined {
  if (!nonempty(raw.ref) || !nonempty(raw.entityKind) || !accepts(raw.entityKind) || !isRecord(raw.fields))
    return undefined;
  const extras = pickEntityExtras(raw);
  return extras
    ? { intent: "entity", ref: raw.ref, entityKind: raw.entityKind, fields: raw.fields, ...extras }
    : undefined;
}

const optOwner = (value: unknown): boolean => value === undefined || isOwnerRef(value);
const validEndpoint = (raw: Row, prefix: "from" | "to", accepts: (kind: string) => boolean): boolean =>
  nonempty(raw[`${prefix}Ref`]) &&
  nonempty(raw[`${prefix}Kind`]) &&
  accepts(raw[`${prefix}Kind`] as string) &&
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

function parseRelationFact(raw: Row, accepts: (kind: string) => boolean): Fact | undefined {
  if (!nonempty(raw.relationType) || !validEndpoint(raw, "from", accepts) || !validEndpoint(raw, "to", accepts))
    return undefined;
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

export function parseProposal(raw: unknown, accepts: (kind: string) => boolean): Proposal | undefined {
  if (!isRecord(raw) || !isRecord(raw.fact)) return undefined;
  const citation = parseCitation(raw.citation);
  if (!citation) return undefined;
  const fact =
    raw.fact.intent === "entity"
      ? parseEntityFact(raw.fact, accepts)
      : raw.fact.intent === "relation"
        ? parseRelationFact(raw.fact, accepts)
        : undefined;
  return fact ? { fact, citation } : undefined;
}
