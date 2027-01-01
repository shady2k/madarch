import { graphRow, type GraphRow } from "@madarch/contract-graph";
import { assertHumanTitle } from "@madarch/entity-runtime";
import type { EntityBase } from "./store.ts";
import { optString, optStringArray, reqString, type JsonRecord } from "./validators.ts";

const TITLE_SCHEMA = {
  kind: "doc.diagram",
  titleField: "title",
  idPrefix: "diagram-",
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
  return structuredClone(parsed.data);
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
function pickProv(data: JsonRecord): Provenance {
  const out: Partial<Record<ProvenanceKey, Evidence>> = {};
  for (const key of PROV_KEYS) {
    const value = data[key];
    if (Object.hasOwn(data, key) && value !== undefined) out[key] = parseProvenance(key, value);
  }
  return out;
}
export const stripProv = (data: JsonRecord): JsonRecord =>
  Object.fromEntries(Object.entries(data).filter(([k]) => !(PROV_KEYS as readonly string[]).includes(k)));
export function makeMeta(id: string, entityType: string, data: JsonRecord, actor: string, now: string): EntityBase {
  const title = reqString(data, "title");
  assertHumanTitle(TITLE_SCHEMA, title);
  const summary = optString(data, "summary", true);
  const body = optString(data, "body", true);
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
    updatedAt: now,
    updatedBy: actor,
  };
}
export function patchMeta(existing: EntityBase, patch: JsonRecord, actor: string, now: string): EntityBase {
  const nextTitle = optString(patch, "title");
  if (nextTitle !== undefined) assertHumanTitle(TITLE_SCHEMA, nextTitle);
  const summary = optString(patch, "summary", true) ?? existing.summary;
  const body = optString(patch, "body", true) ?? existing.body;
  return {
    id: existing.id,
    entityType: existing.entityType,
    title: nextTitle ?? existing.title,
    ...(summary !== undefined ? { summary } : {}),
    ...(body !== undefined ? { body } : {}),
    ...pickProv({ ...existing }),
    ...pickProv(patch),
    tags: optStringArray(patch, "tags") ?? existing.tags,
    version: existing.version + 1,
    createdAt: existing.createdAt,
    updatedAt: now,
    updatedBy: actor,
  };
}
