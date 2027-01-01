import { z } from "zod";
import { expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

const TEXT_FORMATS = new Set(["markdown", "text", "plain"]);
const ENTITY_ROOT = path.resolve(import.meta.dir, "..", "plugins", "entity");

const bodyFieldDecl = z.object({ field: z.string(), format: z.string() });
const entitySchema = z
  .object({
    prefix: z.string().optional(),
    kind: z.string().optional(),
    fields: z
      .union([
        z.record(z.string(), z.object({ type: z.string().optional() })),
        z.array(z.string()).transform((): Record<string, { type?: string }> => ({})),
      ])
      .optional(),
    presentation: z.object({ bodyFields: bodyFieldDecl.array().readonly().optional() }).optional(),
    grounding: z
      .object({
        blocks: z
          .array(z.object({ field: z.string(), kind: z.string() }))
          .readonly()
          .optional(),
      })
      .optional(),
  })
  .refine(
    (schema) =>
      Boolean(schema.prefix || schema.kind) && Boolean(schema.fields || schema.presentation || schema.grounding),
  );
type BodyFieldDecl = z.infer<typeof bodyFieldDecl>;
type LoadedEntitySchema = z.infer<typeof entitySchema>;

const moduleSchemas = z.looseObject({}).transform((mod) => {
  const schemas: LoadedEntitySchema[] = [];
  const seen = new Set<object>();
  for (const value of Object.values(mod)) {
    if (!value || typeof value !== "object" || seen.has(value)) continue;
    const parsed = entitySchema.safeParse(value);
    if (!parsed.success) continue;
    seen.add(value);
    schemas.push(parsed.data);
  }
  return schemas;
});

async function loadEntitySchemas(): Promise<
  readonly { readonly entity: string; readonly schema: LoadedEntitySchema }[]
> {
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
    const schemas = moduleSchemas.parse(await import(schemaPath));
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
    blocks.set(block.field, block.kind);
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

function validateSchemas(entries: readonly { readonly entity: string; readonly schema: LoadedEntitySchema }[]): {
  readonly missing: readonly string[];
  readonly wrongKind: readonly string[];
} {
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
  const [adr] = moduleSchemas.parse(await import(path.join(ENTITY_ROOT, "adr", "src", "spec.ts")));
  expect(adr).toBeDefined();
  const blocks = new Map((adr?.grounding?.blocks ?? []).map((b) => [b.field, b.kind]));
  for (const field of ["context", "decision", "consequences", "body"]) {
    expect(blocks.get(field)).toBe("field");
  }
});
