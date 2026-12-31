import { expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

const TEXT_FORMATS = new Set(["markdown", "text", "plain"]);
const ENTITY_ROOT = path.resolve(import.meta.dir, "..", "plugins", "entity");

interface BodyFieldDecl {
  readonly field: string;
  readonly format: string;
}

interface GroundingBlockDecl {
  readonly field: string;
  readonly kind: string;
}

interface LoadedEntitySchema {
  readonly fields?: Record<string, { readonly type?: string }>;
  readonly presentation?: { readonly bodyFields?: readonly BodyFieldDecl[] };
  readonly grounding?: { readonly blocks?: readonly GroundingBlockDecl[] };
}

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const hasSchemaShape = (rec: Record<string, unknown>): boolean =>
  isRecord(rec.presentation) || isRecord(rec.fields) || isRecord(rec.grounding);

function isSchemaObject(value: unknown): value is LoadedEntitySchema {
  if (!isRecord(value)) return false;
  return (typeof value.prefix === "string" || typeof value.kind === "string") && hasSchemaShape(value);
}

function pickExportedSchemas(mod: Record<string, unknown>): readonly LoadedEntitySchema[] {
  const out: LoadedEntitySchema[] = [];
  const seen = new Set<object>();
  for (const val of Object.values(mod)) {
    if (!isSchemaObject(val) || seen.has(val)) continue;
    seen.add(val);
    out.push(val);
  }
  return out;
}

async function loadEntitySchemas(): Promise<readonly { readonly entity: string; readonly schema: LoadedEntitySchema }[]> {
  const dirs = fs
    .readdirSync(ENTITY_ROOT)
    .filter((name) => fs.statSync(path.join(ENTITY_ROOT, name)).isDirectory())
    .sort();
  const loaded: { entity: string; schema: LoadedEntitySchema }[] = [];
  const unrecognized: string[] = [];

  for (const entity of dirs) {
    const srcDir = path.join(ENTITY_ROOT, entity, "src");
    if (!fs.existsSync(srcDir)) continue;
    const schemaPath = ["schema.ts", "spec.ts"]
      .map((file) => path.join(srcDir, file))
      .find((candidate) => fs.existsSync(candidate));
    if (!schemaPath) continue;
    const mod = (await import(schemaPath)) as Record<string, unknown>;
    const schemas = pickExportedSchemas(mod);
    if (!schemas.length) {
      unrecognized.push(`${entity} (${path.basename(schemaPath)})`);
      continue;
    }
    for (const schema of schemas) loaded.push({ entity, schema });
  }

  expect(unrecognized).toEqual([]);
  return loaded;
}

function groundingKindMap(schema: LoadedEntitySchema): Map<string, string> {
  const blocks = new Map<string, string>();
  for (const block of schema.grounding?.blocks ?? []) {
    if (typeof block.field === "string" && typeof block.kind === "string") blocks.set(block.field, block.kind);
  }
  return blocks;
}

function checkBodyField(
  entity: string,
  schema: LoadedEntitySchema,
  blocks: ReadonlyMap<string, string>,
  entry: BodyFieldDecl,
  out: { missing: string[]; wrongKind: string[] },
): void {
  if (!TEXT_FORMATS.has(entry.format)) return;
  const declaredKind = blocks.get(entry.field);
  if (!declaredKind) {
    out.missing.push(`${entity}.${entry.field} (${entry.format})`);
    return;
  }
  if (schema.fields?.[entry.field]?.type === "text-list" && declaredKind !== "text-list") {
    out.wrongKind.push(`${entity}.${entry.field}: expected text-list, got ${declaredKind}`);
  }
}

function validateSchemas(
  entries: readonly { readonly entity: string; readonly schema: LoadedEntitySchema }[],
): { readonly missing: readonly string[]; readonly wrongKind: readonly string[] } {
  const out = { missing: [] as string[], wrongKind: [] as string[] };
  for (const { entity, schema } of entries) {
    const blocks = groundingKindMap(schema);
    for (const entry of schema.presentation?.bodyFields ?? []) {
      checkBodyField(entity, schema, blocks, entry, out);
    }
  }
  return out;
}

test("all textual entity bodyFields declare grounding.blocks with matching kind", async () => {
  const entries = await loadEntitySchemas();
  expect(entries.length).toBeGreaterThanOrEqual(77);
  const { missing, wrongKind } = validateSchemas(entries);
  expect(missing).toEqual([]);
  expect(wrongKind).toEqual([]);
});

test("gate catches spread and reversed-key bodyFields without grounding", () => {
  const sharedFields = [{ field: "summary", format: "plain" }] as const;
  const fixture: LoadedEntitySchema = {
    fields: { summary: { type: "text" }, details: { type: "text" } },
    presentation: {
      bodyFields: [...sharedFields, { format: "markdown", field: "details" }],
    },
    grounding: { blocks: [{ field: "summary", kind: "field" }] },
  };
  const { missing } = validateSchemas([{ entity: "fixture", schema: fixture }]);
  expect(missing).toEqual(["fixture.details (markdown)"]);
});

test("adr declares grounding.blocks for context, decision, consequences, body", async () => {
  const mod = (await import(path.join(ENTITY_ROOT, "adr", "src", "spec.ts"))) as Record<string, unknown>;
  const adr = pickExportedSchemas(mod)[0];
  expect(adr).toBeDefined();
  const blocks = new Map((adr?.grounding?.blocks ?? []).map((b) => [b.field, b.kind]));
  for (const field of ["context", "decision", "consequences", "body"]) {
    expect(blocks.get(field)).toBe("field");
  }
});
