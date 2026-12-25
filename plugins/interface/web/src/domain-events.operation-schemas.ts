import { JSON_DICTIONARY_PATTERN } from "@madarch/plugin-api";

export const countSnapshotSchema = {
  type: "object",
  additionalProperties: false,
  required: ["revision", "counts"],
  properties: {
    revision: { type: "string", minLength: 1 },
    counts: {
      type: "object",
      additionalProperties: false,
      patternProperties: {
        [JSON_DICTIONARY_PATTERN]: { type: "integer", minimum: 0 },
      },
    },
  },
} as const;
export const operationSchemas = [countSnapshotSchema];
