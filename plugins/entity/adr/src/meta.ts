import type { EntityBase } from "./store.ts";
import { optString, optStringArray, reqString, type JsonRecord } from "./validators.ts";

export function makeMeta(id: string, entityType: string, data: JsonRecord, actor: string, now: string): EntityBase {
  const summary = optString(data, "summary", true);
  const body = optString(data, "body", true);
  return {
    id,
    entityType,
    title: reqString(data, "title"),
    ...(summary !== undefined ? { summary } : {}),
    ...(body !== undefined ? { body } : {}),
    tags: optStringArray(data, "tags") ?? [],
    version: 1,
    createdAt: now,
    updatedAt: now,
    updatedBy: actor,
  };
}

export function patchMeta(existing: EntityBase, patch: JsonRecord, actor: string, now: string): EntityBase {
  const summary = optString(patch, "summary", true) ?? existing.summary;
  const body = optString(patch, "body", true) ?? existing.body;
  return {
    id: existing.id,
    entityType: existing.entityType,
    title: optString(patch, "title") ?? existing.title,
    ...(summary !== undefined ? { summary } : {}),
    ...(body !== undefined ? { body } : {}),
    tags: optStringArray(patch, "tags") ?? existing.tags,
    version: existing.version + 1,
    createdAt: existing.createdAt,
    updatedAt: now,
    updatedBy: actor,
  };
}
