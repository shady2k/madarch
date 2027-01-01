import { assertHumanTitle } from "@madarch/entity-runtime";
import type { EntityBase } from "./store.ts";
import { optString, optStringArray, reqString, type JsonRecord } from "./validators.ts";

const TITLE_SCHEMA = {
  kind: "c4.component",
  titleField: "title",
  idPrefix: "cmp-",
  fields: { title: { type: "text" } },
} as const;
const PROV_KEYS = ["evidence", "validFrom", "verifiedAt", "commitSha", "producerId", "fillMode"] as const;
const EV_KEYS = ["source", "path", "commitSha", "digest", "verifiedAt"] as const;
const isEv = (v: JsonRecord) =>
  EV_KEYS.every((k) => typeof v[k] === "string" && v[k].trim()) &&
  Number.isSafeInteger(v["lineStart"]) &&
  Number.isSafeInteger(v["lineEnd"]);
const parseEv = (v: unknown): unknown => {
  if (typeof v === "string" && v.trim()) return v;
  if (typeof v === "object" && v !== null && !Array.isArray(v) && isEv(v as JsonRecord)) return structuredClone(v);
  throw new Error("Invalid evidence");
};
const parseTs = (k: string, v: unknown): string => {
  if (typeof v !== "string" || !Number.isFinite(Date.parse(v))) throw new Error(`Invalid ${k}`);
  return v;
};
const parseStrPV = (k: string, v: unknown): string => {
  if (typeof v !== "string" || !v.trim()) throw new Error(`Invalid ${k}`);
  if (k === "fillMode" && v !== "deterministic" && v !== "agent") throw new Error("Invalid fillMode");
  return v;
};
const parseProv = (k: string, v: unknown): unknown =>
  k === "evidence" ? parseEv(v) : k === "validFrom" || k === "verifiedAt" ? parseTs(k, v) : parseStrPV(k, v);
export function pickProv(data: JsonRecord): JsonRecord {
  const out: Record<string, unknown> = {};
  for (const k of PROV_KEYS) if (Object.hasOwn(data, k) && data[k] !== undefined) out[k] = parseProv(k, data[k]);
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
