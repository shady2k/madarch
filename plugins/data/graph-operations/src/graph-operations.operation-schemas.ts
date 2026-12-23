const nonEmpty = { type: "string", minLength: 1 } as const;

export const eventsListSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    topic: nonEmpty,
    entityType: nonEmpty,
    entityId: nonEmpty,
    search: { type: "string", maxLength: 200 },
    since: { type: "string", minLength: 1 },
    cursor: { type: "string", pattern: "^[0-9]{1,19}$" },
    limit: { type: "integer", minimum: 1, maximum: 200 },
  },
} as const;

export const countsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["collections"],
  properties: {
    collections: {
      type: "array",
      items: { type: "string", pattern: "^[a-z][a-z0-9-]*\\.list$" },
      maxItems: 256,
    },
  },
} as const;

export const readSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    cursor: nonEmpty,
    limit: { type: "integer", minimum: 1, maximum: 1000 },
    asOf: { type: "string", minLength: 1 },
  },
} as const;

export const operationSchemas = [eventsListSchema, countsSchema, readSchema] as const;
