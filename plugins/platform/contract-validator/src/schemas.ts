export const SCHEMAS = {
  closedEmpty: {
    type: "object",
    additionalProperties: false,
    description: "Closed empty object; forbidden fields are rejected, never stripped.",
  },
  optionalId: {
    type: "object",
    additionalProperties: false,
    properties: {
      id: { type: "string" },
    },
    description: "Closed object with one optional string field.",
  },
  nonEmptyString: {
    type: "string",
    minLength: 1,
    description: "Non-empty string using the standalone Ajv runtime helper.",
  },
  positiveInteger: {
    type: "integer",
    minimum: 1,
    description: "Strict positive integer; no coercion from strings or fractional numbers.",
  },
  cappedInteger: {
    type: "integer",
    maximum: 100,
    description: "Integer capped at 100; no coercion from strings or fractional numbers.",
  },
};
