const nonBlank = { type: "string", pattern: "\\S" } as const;

export const emptySchema = {
  type: "object",
  additionalProperties: false,
} as const;

export const seedSchema = {
  type: "object",
  additionalProperties: false,
  required: ["requestId"],
  properties: { requestId: nonBlank },
} as const;

export const operationSchemas = [emptySchema, seedSchema] as const;
