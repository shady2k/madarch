const nonBlank = { type: "string", pattern: "\\S" } as const;
const owner = {
  type: "object",
  additionalProperties: false,
  properties: { entityKind: nonBlank, id: nonBlank },
  required: ["entityKind", "id"],
} as const;

export const ownerListInput = {
  type: "object",
  additionalProperties: false,
  properties: { owner },
  required: ["owner"],
} as const;

export const operationSchemas = [ownerListInput] as const;
