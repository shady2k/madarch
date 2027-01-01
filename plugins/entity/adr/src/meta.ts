import { assertHumanTitle } from "@madarch/entity-runtime";
import type { EntityBase } from "./store.ts";
import { asRecord, optString, optStringArray, reqString, type JsonRecord } from "./validators.ts";

const TITLE_SCHEMA = {
  kind: "doc.adr",
  titleField: "title",
  idPrefix: "adr-",
  fields: { title: { type: "text" } },
} as const;
const PROV_KEYS = ["evidence", "validFrom", "verifiedAt", "commitSha", "producerId", "fillMode"] as const;
const isEv = (v: JsonRecord) =>
  ["source", "path", "commitSha", "digest", "verifiedAt"].every((k) => typeof v[k] === "string" && v[k].trim()) &&
  Number.isSafeInteger(v["lineStart"]) &&
  Number.isSafeInteger(v["lineEnd"]);
const parseEvidence = (v: unknown): unknown => {
  if (typeof v === "string" && v.trim()) return v;
  if (typeof v === "object" && v !== null && !Array.isArray(v) && isEv(asRecord(v, "evidence")))
    return structuredClone(v);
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
const parsePV = (k: string, v: unknown): unknown =>
  k === "evidence" ? parseEvidence(v) : k === "validFrom" || k === "verifiedAt" ? parseTs(k, v) : parseStrPV(k, v);
export const pickProv = (d: JsonRecord): JsonRecord =>
  Object.fromEntries(
    PROV_KEYS.flatMap((k) => (Object.hasOwn(d, k) && d[k] !== undefined ? [[k, parsePV(k, d[k])]] : [])),
  );
export const preservesDet = (prior: unknown, incoming: JsonRecord): boolean =>
  typeof prior === "object" &&
  prior !== null &&
  (prior as JsonRecord)["fillMode"] === "deterministic" &&
  incoming["fillMode"] === "agent";
export const stripProv = (d: JsonRecord): JsonRecord =>
  Object.fromEntries(Object.entries(d).filter(([k]) => !(PROV_KEYS as readonly string[]).includes(k)));
const norm = (v: unknown): unknown => {
  if (typeof v === "object" && v !== null && !Array.isArray(v) && isEv(v as JsonRecord)) {
    const { source, path, lineStart, lineEnd, commitSha, digest } = v as JsonRecord;
    return { source, path, lineStart, lineEnd, commitSha, digest };
  }
  return v === undefined ? null : v;
};
export const sameProps = (a: JsonRecord, b: JsonRecord, keys: readonly string[]): boolean =>
  keys.every((k) => /^(validFrom|verifiedAt)$/.test(k) || JSON.stringify(norm(a[k])) === JSON.stringify(norm(b[k])));
export async function derivedId(prefix: string, parts: readonly unknown[]): Promise<string> {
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
    updatedAt: now,
    updatedBy: actor,
  };
}
export function patchMeta(ex: EntityBase, patch: JsonRecord, actor: string, now: string): EntityBase {
  const nextTitle = optString(patch, "title");
  if (nextTitle !== undefined) assertHumanTitle(TITLE_SCHEMA, nextTitle);
  const [summary, body] = [optString(patch, "summary", true) ?? ex.summary, optString(patch, "body", true) ?? ex.body];
  return {
    id: ex.id,
    entityType: ex.entityType,
    title: nextTitle ?? ex.title,
    ...(summary !== undefined ? { summary } : {}),
    ...(body !== undefined ? { body } : {}),
    ...pickProv({ ...ex }),
    ...pickProv(patch),
    tags: optStringArray(patch, "tags") ?? ex.tags,
    version: ex.version + 1,
    createdAt: ex.createdAt,
    updatedAt: now,
    updatedBy: actor,
  };
}
