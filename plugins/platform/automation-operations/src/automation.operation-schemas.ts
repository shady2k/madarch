const nonBlank = { type: "string", pattern: "\\S" } as const;

export const emptySchema = {
  type: "object",
  additionalProperties: false,
} as const;

export const idSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id"],
  properties: { id: nonBlank },
} as const;

export const revisionSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id", "revision"],
  properties: { id: nonBlank, revision: nonBlank },
} as const;

export const operationSchemas = [emptySchema, idSchema, revisionSchema] as const;
