import type { ObjectBodyField, ObjectPresentation } from "@madarch/contract-object";
import type { EntitySchema } from "./schema.ts";

/**
 * Derive default bodyFields only from explicit schema metadata.
 * A bare `summaryField` is not safe to promote to a markdown body because
 * technical schemas store short values there (e.g. `format`, `email`, `dbms`,
 * `url`, `outcome`). Schemas that want prose fields in the reading body declare
 * `presentation.bodyFields` explicitly.
 */
export function deriveBodyFields(s: EntitySchema): readonly ObjectBodyField[] {
  void s;
  return Object.freeze([]);
}

export function resolvePresentation(s: EntitySchema): ObjectPresentation {
  const existing = s.presentation;
  const declared = existing?.bodyFields;
  if (existing && declared && Array.isArray(declared) && declared.length > 0) {
    return structuredClone({ ...existing, bodyFields: declared });
  }
  const bodyFields = deriveBodyFields(s);
  return Object.freeze({
    ...(existing ? structuredClone(existing) : {}),
    version: "1.0.0",
    acceptsBlocks: existing?.["acceptsBlocks"] === true,
    bodyFields,
  });
}
