const nonBlank = { type: "string", pattern: "\\S" } as const;

export const listSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    kind: { anyOf: [{ type: "string", enum: ["all", "templates", "plugins"] }, { type: "null" }] },
    source: { type: "string" },
  },
} as const;

export const addSourceSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id", "url"],
  properties: {
    id: nonBlank,
    url: nonBlank,
    label: { type: "string" },
  },
} as const;

export const operationSchemas = [listSchema, addSourceSchema] as const;
