import type {
  FillAgentCitation,
  FillAgentFact,
  FillAgentParseResult,
  FillAgentProposal,
  FillAgentSessionInput,
  FillEntityIntent,
  FillOwnerRef,
} from "@madarch/contract-fill";

export const MAX_PROPOSALS_PER_TURN = 32;
export const MAX_PROPOSALS_TOTAL = 128;
export const MAX_CITATION_LINES = 100;

export type Value = string | number | boolean | null | readonly Value[] | Row;
export interface Row {
  readonly [key: string]: Value | undefined;
}
type Raw = Awaited<ReturnType<FillAgentSessionInput["readTool"]>>;
const rawObject = (value: Raw): value is object => value !== null && typeof value === "object" && !Array.isArray(value);
const isArray = (value: Value | undefined): value is readonly Value[] => Array.isArray(value);
const isRecord = (value: Value | undefined): value is Row => rawObject(value);

function children(value: object): readonly Raw[] {
  if (Array.isArray(value)) {
    const items: readonly Raw[] = value;
    return items;
  }
  const fields: readonly Raw[] = Object.values(value);
  return fields.filter((item) => item !== undefined);
}
function isValue(root: Raw): root is Value {
  const pending: Visit[] = [{ value: root }];
  const active = new Set<object>();
  while (pending.length) {
    const next = pending.pop();
    if (!next) break;
    if (!visitValue(next, active, pending)) return false;
  }
  return true;
}
type Visit = { value: Raw; leave?: true };
function visitValue({ value, leave }: Visit, active: Set<object>, pending: Visit[]): boolean {
  if (value === null) return true;
  if (typeof value !== "object") return ["string", "number", "boolean"].includes(typeof value);
  if (leave) {
    active.delete(value);
    return true;
  }
  if (active.has(value)) return false;
  active.add(value);
  pending.push({ value, leave: true });
  for (const child of children(value)) pending.push({ value: child });
  return true;
}
export const record = (value: Raw): Row => (isValue(value) && isRecord(value) ? value : {});
export const nonempty = (value: Value | undefined): value is string =>
  typeof value === "string" && value.trim().length > 0;
export const positiveInt = (value: Value | undefined): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 1;

const optStr = (value: Value | undefined): value is string | undefined => value === undefined || nonempty(value);
const optRec = (value: Value | undefined): value is Row | undefined => value === undefined || isRecord(value);

type OwnerRef = Omit<FillOwnerRef, "where"> & { readonly where: Row };
function isOwnerRef(value: Value | undefined): value is OwnerRef {
  return isRecord(value) && nonempty(value.ref) && nonempty(value.kind) && isRecord(value.where);
}

type ParsedResponse =
  | Exclude<FillAgentParseResult, { ok: true }>
  | (Omit<Extract<FillAgentParseResult, { ok: true }>, "proposals"> & { readonly proposals: readonly Value[] });
function responseObject(raw: Raw): Row | undefined {
  return isValue(raw) && isRecord(raw) ? raw : undefined;
}
function validStatus(status: Value | undefined): status is Extract<ParsedResponse, { ok: true }>["status"] {
  return status === "continue" || status === "complete" || status === "partial";
}
function responseExtras(handoff: string | undefined, completedKinds: readonly string[] | undefined) {
  return { ...(handoff ? { handoff } : {}), ...(completedKinds === undefined ? {} : { completedKinds }) };
}
function parseResponseObject(raw: Row): ParsedResponse {
  const { proposals, status, handoff: note, completedKinds: kinds } = raw;
  if (Object.hasOwn(raw, "tokens")) return { ok: false, error: "response must not include tokens" };
  if (!isArray(proposals)) return { ok: false, error: "proposals must be an array" };
  if (!validStatus(status)) {
    return { ok: false, error: "status must be continue, complete, or partial" };
  }
  if (note !== undefined && typeof note !== "string") return { ok: false, error: "handoff must be a string" };
  const handoff = note?.trim();
  const completedKinds = completedKindList(kinds);
  if (completedKinds === false) return { ok: false, error: "completedKinds must be an array of non-empty strings" };
  return {
    ok: true,
    status,
    proposals,
    ...responseExtras(handoff, completedKinds),
  };
}

function completedKindList(raw: Value | undefined): readonly string[] | undefined | false {
  if (raw === undefined) return undefined;
  if (!isArray(raw) || !raw.every(nonempty)) return false;
  return raw.map((kind) => kind.trim());
}
export function parseResponse(text: string): ParsedResponse {
  let raw: Raw;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: "response must be valid JSON" };
  }
  const row = responseObject(raw);
  return row ? parseResponseObject(row) : { ok: false, error: "response must be a JSON object" };
}

function parseCitation(raw: Value | undefined): FillAgentCitation | undefined {
  if (!isRecord(raw) || !nonempty(raw.id) || !positiveInt(raw.lineStart) || !positiveInt(raw.lineEnd)) return undefined;
  if (raw.lineEnd < raw.lineStart || raw.lineEnd - raw.lineStart >= MAX_CITATION_LINES) return undefined;
  return { id: raw.id, lineStart: raw.lineStart, lineEnd: raw.lineEnd };
}

function isRequiredRelations(value: Value | undefined): value is Readonly<Record<string, readonly OwnerRef[]>> {
  return (
    isRecord(value) && Object.values(value).every((refs) => isArray(refs) && refs.length > 0 && refs.every(isOwnerRef))
  );
}
function ownerFields({ ownerRef, ownerKind, ownerWhere }: Row) {
  if (!optStr(ownerRef) || !optStr(ownerKind) || !optRec(ownerWhere)) return undefined;
  return {
    ...(ownerRef === undefined ? {} : { ownerRef }),
    ...(ownerKind === undefined ? {} : { ownerKind }),
    ...(ownerWhere === undefined ? {} : { ownerWhere }),
  };
}
function pickEntityExtras(
  raw: Row,
): Pick<FillEntityIntent, "ownerRef" | "ownerKind" | "ownerWhere" | "requiredRelations"> | undefined {
  const owner = ownerFields(raw);
  if (!owner) return undefined;
  const requiredRelations = raw.requiredRelations;
  if (requiredRelations === undefined) return owner;
  return isRequiredRelations(requiredRelations) ? { ...owner, requiredRelations } : undefined;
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

function endpoint(raw: Row, prefix: "from" | "to", allowed: ReadonlySet<string>) {
  const ref = raw[`${prefix}Ref`];
  const kind = raw[`${prefix}Kind`];
  const where = raw[`${prefix}Where`];
  const owner = raw[`${prefix}Owner`];
  if (!nonempty(ref) || !nonempty(kind) || !allowed.has(kind) || !optRec(where)) return undefined;
  if (owner !== undefined && !isOwnerRef(owner)) return undefined;
  return { ref, kind, where, owner };
}
function parseRelationFact(raw: Row, allowed: ReadonlySet<string>): FillAgentFact | undefined {
  const { relationType, note } = raw;
  if (!nonempty(relationType) || (note !== undefined && typeof note !== "string")) return undefined;
  const from = endpoint(raw, "from", allowed);
  const to = endpoint(raw, "to", allowed);
  if (!from || !to) return undefined;
  return relationFields(relationType, from, to, note);
}
function relationFields(
  relationType: string,
  from: NonNullable<ReturnType<typeof endpoint>>,
  to: NonNullable<ReturnType<typeof endpoint>>,
  note: string | undefined,
): FillAgentFact {
  return {
    intent: "relation",
    relationType,
    fromRef: from.ref,
    fromKind: from.kind,
    toRef: to.ref,
    toKind: to.kind,
    ...(from.where === undefined ? {} : { fromWhere: from.where }),
    ...(from.owner === undefined ? {} : { fromOwner: from.owner }),
    ...(to.where === undefined ? {} : { toWhere: to.where }),
    ...(to.owner === undefined ? {} : { toOwner: to.owner }),
    ...(note === undefined ? {} : { note }),
  };
}

export function parseProposal(
  raw: Value | undefined,
  allowedKinds: ReadonlySet<string>,
): FillAgentProposal | undefined {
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
