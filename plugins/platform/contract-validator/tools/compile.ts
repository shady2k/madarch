import Ajv from "ajv";
import standaloneCode from "ajv/dist/standalone/index.js";
import type { RawJsonInput } from "../src/json-data.ts";
import { canonicalSchemaObject } from "../src/schema-key.ts";
import { assertClosedSchema } from "./schema-profile.ts";
import { shareDefinitions } from "./shared-definitions.ts";

const AJV_OPTIONS = {
  allErrors: true,
  strict: true,
  allowUnionTypes: false,
  coerceTypes: false as const,
  useDefaults: false,
  removeAdditional: false as const,
  ownProperties: true,
  inlineRefs: false,
  code: { source: true, esm: true, lines: true },
};

interface Declaration {
  readonly location: string;
  readonly schema: RawJsonInput;
}

type Compiler = InstanceType<typeof Ajv>;

function register(ajv: Compiler, location: string, schema: object, id: string): void {
  try {
    ajv.addSchema(schema, id);
    if (!ajv.getSchema(id)) throw new Error("Ajv did not compile the schema");
  } catch (cause) {
    throw new Error(`${location}#: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
  }
}

export function compileStandalone(declarations: readonly Declaration[]) {
  const ajv = new Ajv(AJV_OPTIONS);
  const share = shareDefinitions((id, schema) => {
    ajv.addSchema(schema, id);
  });
  const refs = new Map<string, string>();
  const validators = new Map<string, string>();
  for (const declaration of declarations) {
    assertClosedSchema(declaration.schema, `${declaration.location}#`);
    const canonical = canonicalSchemaObject(declaration.schema);
    const key = JSON.stringify(canonical);
    // Identical canonical content shares one validator; distinct content has a distinct full key.
    if (validators.has(key)) continue;
    const id = `validator${String(refs.size)}`;
    register(ajv, declaration.location, share(canonical), id);
    refs.set(id, id);
    validators.set(key, id);
  }
  return { source: standaloneCode(ajv, Object.fromEntries(refs)), validators };
}
