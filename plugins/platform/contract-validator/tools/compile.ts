import Ajv from "ajv";
import standaloneCode from "ajv/dist/standalone/index.js";
import { schemaKey } from "../src/schema-key.ts";
import { MAX_RAW_ERRORS } from "../src/validation.ts";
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
  readonly schema: unknown;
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

function boundStandaloneErrors(source: string): string {
  const cap = String(MAX_RAW_ERRORS);
  let pushCount = 0;
  let loopCount = 0;
  let rollbackCount = 0;
  const bounded = source
    .replace(
      /^(\s*)for\s*\(\s*const\s+(key\d+)\s+of\s+Object\.keys\(([^)]+)\)\s*\)\s*\{$/gm,
      (_match, indent: string, key: string, target: string) => {
        loopCount += 1;
        return `${indent}for (const ${key} of Object.keys(${target})) {\n${indent}  if (vErrors !== null && vErrors.length >= ${cap}) break;`;
      },
    )
    .replace(/^(\s*)vErrors\.push\((err\d+)\);$/gm, (_match, indent: string, errVar: string) => {
      pushCount += 1;
      return `${indent}if (vErrors.length < ${cap}) vErrors.push(${errVar});`;
    })
    .replace(/^(\s*)vErrors\.length\s*=\s*(_errs\d+);$/gm, (_match, indent: string, mark: string) => {
      rollbackCount += 1;
      return `${indent}if (${mark} < vErrors.length) vErrors.length = ${mark};`;
    });
  if (source.includes("vErrors.push(") && pushCount === 0) {
    throw new Error("Ajv standalone error format changed; update boundStandaloneErrors");
  }
  if (source.includes("of Object.keys(") && loopCount === 0) {
    throw new Error("Ajv standalone Object.keys loop format changed; update boundStandaloneErrors");
  }
  if (source.includes("vErrors.length =") && rollbackCount === 0) {
    throw new Error("Ajv standalone rollback format changed; update boundStandaloneErrors");
  }
  return bounded;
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
    const key = schemaKey(declaration.schema);
    // Identical canonical content shares one validator; distinct content has a distinct full key.
    if (validators.has(key)) continue;
    const id = `validator${String(refs.size)}`;
    register(ajv, declaration.location, share(JSON.parse(key) as Record<string, unknown>), id);
    refs.set(id, id);
    validators.set(key, id);
  }
  return { source: boundStandaloneErrors(standaloneCode(ajv, Object.fromEntries(refs))), validators };
}
