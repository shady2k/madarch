import { MAX_JSON_DEPTH, jsonValueDefinitions, jsonValueRef } from "@madarch/plugin-api";

export const payloadDepth = MAX_JSON_DEPTH - 1;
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

const trigger = {
  anyOf: [
    { ...emptySchema, required: ["manual"], properties: { manual: { type: "boolean", enum: [true] } } },
    { ...emptySchema, required: ["topic"], properties: { topic: nonBlank } },
    { ...emptySchema, required: ["cron", "timeZone"], properties: { cron: nonBlank, timeZone: nonBlank } },
  ],
} as const;
const definitions = jsonValueDefinitions(payloadDepth);
export const ruleSchema = {
  ...emptySchema,
  required: ["name", "enabled", "trigger", "operation"],
  properties: {
    name: nonBlank,
    enabled: { type: "boolean" },
    trigger,
    operation: nonBlank,
    input: jsonValueRef(payloadDepth),
  },
  definitions,
} as const;
const updateFullSchema = {
  ...emptySchema,
  required: [...revisionSchema.required, ...ruleSchema.required],
  properties: { ...revisionSchema.properties, ...ruleSchema.properties },
} as const;
const updateToggleSchema = {
  ...revisionSchema,
  required: [...revisionSchema.required, "enabled"],
  properties: { ...revisionSchema.properties, enabled: { type: "boolean" } },
} as const;
export const updateSchema = {
  anyOf: [updateToggleSchema, updateFullSchema],
  definitions,
} as const;
export const dispatchSchema = {
  ...revisionSchema,
  properties: { ...revisionSchema.properties, input: jsonValueRef(payloadDepth) },
  definitions,
} as const;

export const schedulePreviewSchema = {
  ...emptySchema,
  required: ["cron", "timeZone"],
  properties: {
    cron: nonBlank,
    timeZone: nonBlank,
    count: { type: "integer", minimum: 1, maximum: 10 },
  },
} as const;

export const operationSchemas = [
  emptySchema,
  idSchema,
  revisionSchema,
  ruleSchema,
  updateSchema,
  dispatchSchema,
  schedulePreviewSchema,
] as const;
