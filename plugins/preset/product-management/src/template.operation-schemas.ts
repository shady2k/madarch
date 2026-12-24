import { PRODUCT_MANAGEMENT_PRESET } from "./preset.ts";

const nonBlank = { type: "string", pattern: "\\S" } as const;
const sectionIds = PRODUCT_MANAGEMENT_PRESET.sections.map((section) => section.id);

const settingsPatch = {
  type: "object",
  additionalProperties: false,
  properties: {
    title: nonBlank,
    description: nonBlank,
    visibleSections: {
      type: "array",
      items: { type: "string", enum: sectionIds },
    },
  },
} as const;

export const emptySchema = {
  type: "object",
  additionalProperties: false,
} as const;

export const applySchema = {
  type: "object",
  additionalProperties: false,
  required: ["requestId"],
  properties: {
    requestId: nonBlank,
    settings: settingsPatch,
  },
} as const;

export const configureSchema = {
  type: "object",
  additionalProperties: false,
  required: ["requestId", "settings"],
  properties: {
    requestId: nonBlank,
    settings: settingsPatch,
  },
} as const;

export const operationSchemas = [emptySchema, applySchema, configureSchema] as const;
