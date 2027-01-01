import { graphRow, type GraphRow } from "@madarch/contract-graph";
import { assertHumanTitle } from "@madarch/entity-runtime";
import type { EntityBase } from "./store.ts";
import { optString, optStringArray, reqString, type JsonRecord } from "./validators.ts";

const TITLE_SCHEMA = {
  kind: "doc.adr",
  titleField: "title",
  idPrefix: "adr-",
  fields: { title: { type: "text" } },
} as const;
const PROV_KEYS = ["evidence", "validFrom", "verifiedAt", "commitSha", "producerId", "fillMode"] as const;
const EV_KEYS = ["source", "path", "commitSha", "digest", "verifiedAt"] as const;
type RawField = JsonRecord[string];
type ProvenanceKey = (typeof PROV_KEYS)[number];
type EvidenceAnchor = Readonly<Record<(typeof EV_KEYS)[number], string>> & {
  readonly lineStart: number;
  readonly lineEnd: number;
};
type Evidence = string | (GraphRow & EvidenceAnchor);
type Provenance = Readonly<Partial<Record<ProvenanceKey, Evidence>>>;

const isEvidence = (value: GraphRow): value is GraphRow & EvidenceAnchor =>
  EV_KEYS.every((key) => typeof value[key] === "string" && value[key].trim()) &&
  Number.isSafeInteger(value["lineStart"]) &&
  Number.isSafeInteger(value["lineEnd"]);

function parseEvidence(value: RawField): Evidence {
  if (typeof value === "string" && value.trim()) return value;
  const parsed = graphRow.safeParse(value);
  if (!parsed.success || !isEvidence(parsed.data)) throw new Error("Invalid evidence");
  return parsed.data;
}
function timestamp(key: "validFrom" | "verifiedAt", value: RawField): string {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) throw new Error(`Invalid ${key}`);
  return value;
}
function provenanceText(key: "commitSha" | "producerId" | "fillMode", value: RawField): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`Invalid ${key}`);
  if (key === "fillMode" && value !== "deterministic" && value !== "agent") throw new Error("Invalid fillMode");
  return value;
}
function parseProvenance(key: ProvenanceKey, value: RawField): Evidence {
  if (key === "evidence") return parseEvidence(value);
  if (key === "validFrom" || key === "verifiedAt") return timestamp(key, value);
  return provenanceText(key, value);
}
export function pickProv(data: JsonRecord): Provenance {
  const out: Partial<Record<ProvenanceKey, Evidence>> = {};
  for (const key of PROV_KEYS) {
    const value = data[key];
    if (Object.hasOwn(data, key) && value !== undefined) out[key] = parseProvenance(key, value);
  }
  return out;
}
export const preservesDet = (prior: object | undefined, incoming: JsonRecord): boolean =>
  prior !== undefined && "fillMode" in prior && prior.fillMode === "deterministic" && incoming["fillMode"] === "agent";
export const stripProv = (d: JsonRecord): JsonRecord =>
  Object.fromEntries(Object.entries(d).filter(([k]) => !(PROV_KEYS as readonly string[]).includes(k)));
function comparable(value: RawField): string | undefined {
  const parsed = graphRow.safeParse(value);
  if (parsed.success && isEvidence(parsed.data)) {
    const { source, path, lineStart, lineEnd, commitSha, digest } = parsed.data;
    return JSON.stringify({ source, path, lineStart, lineEnd, commitSha, digest });
  }
  return JSON.stringify(value ?? null);
}
export const sameProps = (a: JsonRecord, b: JsonRecord, keys: readonly string[]): boolean =>
  keys.every((key) => key === "validFrom" || key === "verifiedAt" || comparable(a[key]) === comparable(b[key]));
export async function derivedId(prefix: string, parts: readonly string[]): Promise<string> {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(parts)));
  return `${prefix}-${Array.from(new Uint8Array(h), (b) => b.toString(16).padStart(2, "0")).join("")}`;
}
export function makeMeta(id: string, entityType: string, data: JsonRecord, actor: string, now: string): EntityBase {
  const title = reqString(data, "title");
  assertHumanTitle(TITLE_SCHEMA, title);
  const [summary, body] = [optString(data, "summary", true), optString(data, "body", true)];
  return {
    id,
    entityType,
    title,
    ...(summary !== undefined ? { summary } : {}),
    ...(body !== undefined ? { body } : {}),
    ...pickProv(data),
    tags: optStringArray(data, "tags") ?? [],
    version: 1,
    createdAt: now,
    createdBy: actor,
    updatedAt: now,
    updatedBy: actor,
  };
}
function patchedTitle(patch: JsonRecord, fallback: string): string {
  const nextTitle = optString(patch, "title");
  if (nextTitle !== undefined) assertHumanTitle(TITLE_SCHEMA, nextTitle);
  return nextTitle ?? fallback;
}
export function patchMeta(ex: EntityBase, patch: JsonRecord, actor: string, now: string): EntityBase {
  const [summary, body] = [optString(patch, "summary", true) ?? ex.summary, optString(patch, "body", true) ?? ex.body];
  return {
    id: ex.id,
    entityType: ex.entityType,
    title: patchedTitle(patch, ex.title),
    ...(summary !== undefined ? { summary } : {}),
    ...(body !== undefined ? { body } : {}),
    ...pickProv({ ...ex }),
    ...pickProv(patch),
    tags: optStringArray(patch, "tags") ?? ex.tags,
    version: ex.version + 1,
    createdAt: ex.createdAt,
    ...(ex.createdBy !== undefined ? { createdBy: ex.createdBy } : {}),
    updatedAt: now,
    updatedBy: actor,
  };
}
