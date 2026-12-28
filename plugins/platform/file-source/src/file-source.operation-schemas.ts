const positiveInt = { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER } as const;

export const fileSourceReadSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id"],
  properties: {
    id: { type: "string", pattern: "\\S" },
    lineStart: positiveInt,
    lineEnd: positiveInt,
    columnStart: positiveInt,
  },
} as const;

export const operationSchemas = [fileSourceReadSchema] as const;
