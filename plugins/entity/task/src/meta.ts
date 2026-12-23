import type { EntityBase } from "./store.ts";
import { optString, optStringArray, reqString, type JsonRecord } from "./validators.ts";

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
function pickProv(data: JsonRecord): JsonRecord {
  const out: Record<string, unknown> = {};
  for (const k of PROV_KEYS) if (Object.hasOwn(data, k) && data[k] !== undefined) out[k] = parseProv(k, data[k]);
  return out;
}
export const stripProv = (data: JsonRecord): JsonRecord =>
  Object.fromEntries(Object.entries(data).filter(([k]) => !(PROV_KEYS as readonly string[]).includes(k)));
function buildMeta(id: string, entityType: string, title: string, summary: string | undefined, body: string | undefined, prov: JsonRecord, tags: readonly string[], version: number, createdAt: string, updatedAt: string, updatedBy: string): EntityBase {
  return { id, entityType, title, ...(summary !== undefined ? { summary } : {}), ...(body !== undefined ? { body } : {}), ...prov, tags, version, createdAt, updatedAt, updatedBy };
}
export const makeMeta = (id: string, entityType: string, data: JsonRecord, actor: string, now: string): EntityBase =>
  buildMeta(id, entityType, reqString(data, "title"), optString(data, "summary", true), optString(data, "body", true), pickProv(data), optStringArray(data, "tags") ?? [], 1, now, now, actor);
export const patchMeta = (e: EntityBase, patch: JsonRecord, actor: string, now: string): EntityBase =>
  buildMeta(e.id, e.entityType, optString(patch, "title") ?? e.title, optString(patch, "summary", true) ?? e.summary, optString(patch, "body", true) ?? e.body, { ...pickProv({ ...e }), ...pickProv(patch) }, optStringArray(patch, "tags") ?? e.tags, e.version + 1, e.createdAt, now, actor);
