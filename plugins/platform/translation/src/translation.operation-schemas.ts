const nonBlank = { type: "string", pattern: "\\S" } as const;

export const translationReadSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id"],
  properties: {
    id: nonBlank,
    locale: nonBlank,
    lang: nonBlank,
  },
} as const;

export const translationRunSchema = {
  type: "object",
  additionalProperties: false,
  required: ["entityType"],
  properties: {
    id: nonBlank,
    entityId: nonBlank,
    entityType: { type: "string", pattern: "^[a-z][a-z0-9-]*$" },
    kind: { type: "string" },
    version: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
    revokedAt: { type: ["string", "null"] },
    deleted: { type: "boolean" },
  },
} as const;

export const operationSchemas = [translationReadSchema, translationRunSchema] as const;
