import { expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

const TEXT_FORMATS = new Set(["markdown", "text", "plain"]);
const ENTITY_ROOT = path.resolve(import.meta.dir, "..", "plugins", "entity");

function collectEntityFiles(): readonly { readonly entity: string; readonly source: string }[] {
  const dirs = fs
    .readdirSync(ENTITY_ROOT)
    .filter((name) => fs.statSync(path.join(ENTITY_ROOT, name)).isDirectory())
    .sort();
  return dirs.flatMap((entity) => {
    const srcDir = path.join(ENTITY_ROOT, entity, "src");
    if (!fs.existsSync(srcDir)) return [];
    const schemaPath = ["schema.ts", "spec.ts"]
      .map((file) => path.join(srcDir, file))
      .find((candidate) => fs.existsSync(candidate));
    if (!schemaPath) return [];
    return [{ entity, source: fs.readFileSync(schemaPath, "utf8") }];
  });
}

function matchBodyFieldsBlock(source: string): string | undefined {
  const inline = source.match(/bodyFields\s*:\s*(?:Object\.freeze\()?\s*\[([^\]]*)\]/s);
  if (inline?.[1]) return inline[1];
  const ref = source.match(/bodyFields\s*:\s*([A-Z_][A-Z0-9_]*)/);
  if (!ref?.[1]) return undefined;
  return source.match(new RegExp(`const\\s+${ref[1]}\\s*=\\s*(?:Object\\.freeze\\()?\\s*\\[([^\\]]*)\\]`, "s"))?.[1];
}

function extractBodyFields(source: string): readonly { readonly field: string; readonly format: string }[] {
  const block = matchBodyFieldsBlock(source);
  if (!block) return [];
  const seen = new Set<string>();
  const out: { field: string; format: string }[] = [];
  for (const m of block.matchAll(/field:\s*"([^"]+)"[^}]*?format:\s*"([^"]+)"/g)) {
    const field = m[1] ?? "";
    const format = m[2] ?? "";
    if (!field || seen.has(field)) continue;
    seen.add(field);
    out.push({ field, format });
  }
  return out;
}

function extractGroundingBlocks(source: string): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  const gIdx = source.indexOf("grounding:");
  if (gIdx < 0) return out;
  const bm = source.slice(gIdx).match(/blocks\s*:\s*(?:Object\.freeze\()?\s*\[([^\]]*)\]/s);
  if (!bm?.[1]) return out;
  for (const m of bm[1].matchAll(/field:\s*"([^"]+)"[^}]*?kind:\s*"([^"]+)"/g)) {
    const field = m[1];
    const kind = m[2];
    if (field && kind) out.set(field, kind);
  }
  return out;
}

function isTextListField(source: string, field: string): boolean {
  const re = new RegExp(`\\b${field}\\s*:\\s*\\{([^}]*)\\}`, "s");
  const match = source.match(re);
  return Boolean(match?.[1] && /type\s*:\s*"text-list"/.test(match[1]));
}

test("all textual entity bodyFields declare grounding.blocks with matching kind", () => {
  const entries = collectEntityFiles();
  expect(entries.length).toBeGreaterThanOrEqual(77);
  const missing: string[] = [];
  const wrongKind: string[] = [];

  for (const { entity, source } of entries) {
    const blocks = extractGroundingBlocks(source);
    for (const { field, format } of extractBodyFields(source)) {
      if (!TEXT_FORMATS.has(format)) continue;
      const declaredKind = blocks.get(field);
      if (!declaredKind) {
        missing.push(`${entity}.${field} (${format})`);
        continue;
      }
      if (isTextListField(source, field) && declaredKind !== "text-list") {
        wrongKind.push(`${entity}.${field}: expected text-list, got ${declaredKind}`);
      }
    }
  }

  expect(missing).toEqual([]);
  expect(wrongKind).toEqual([]);
});

test("adr declares grounding.blocks for context, decision, consequences, body", () => {
  const adrSpec = fs.readFileSync(path.join(ENTITY_ROOT, "adr", "src", "spec.ts"), "utf8");
  const blocks = extractGroundingBlocks(adrSpec);
  for (const field of ["context", "decision", "consequences", "body"]) {
    expect(blocks.get(field)).toBe("field");
  }
});
