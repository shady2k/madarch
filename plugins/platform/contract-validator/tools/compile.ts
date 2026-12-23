import Ajv from "ajv";
import standaloneCode from "ajv/dist/standalone/index.js";
import { assertClosedSchema } from "./schema-profile.ts";

import { SCHEMAS } from "../src/schemas.ts";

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
