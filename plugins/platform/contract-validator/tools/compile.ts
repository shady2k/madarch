import Ajv from "ajv";
import standaloneCode from "ajv/dist/standalone/index.js";
import { assertClosedSchema } from "./schema-profile.ts";

const SCHEMAS: Readonly<Record<string, object>> = {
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

const AJV_OPTIONS = {
  allErrors: false,
  strict: true,
  strictSchema: true,
  strictTypes: true,
  allowUnionTypes: false,
  coerceTypes: false as const,
  useDefaults: false,
  removeAdditional: false as const,
  ownProperties: true,
  code: { source: true, esm: true, lines: true },
};

export function compileStandalone(): string {
  const ajv = new Ajv(AJV_OPTIONS);
  const refs: Record<string, string> = {};
  for (const [name, schema] of Object.entries(SCHEMAS)) {
    assertClosedSchema(schema, `#/${name}`);
    ajv.addSchema(schema, name);
    refs[name] = name;
  }
  return standaloneCode(ajv, refs);
}
