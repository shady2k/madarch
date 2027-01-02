import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "bun:test";
import type { JsonValue } from "../packages/contracts/object/src/index.ts";
import { checkArchifyNormalize } from "../gates/archify-normalize.ts";
import { TS_EXTS, walkFiles } from "../gates/scan.ts";
import { buildAroundArchify } from "../plugins/page/object/src/around-diagram.ts";
import { buildArchitectureDocument } from "../plugins/renderer/archify/src/document.ts";
import { renderArchifyDocument } from "../plugins/renderer/archify/src/engine.ts";
import {
  AUTO_COMPONENT_BRAND_MAX_LABEL_UNITS,
  AUTO_COMPONENT_MAX_LABEL_UNITS,
  AUTO_COMPONENT_MAX_SUBLABEL_UNITS,
  archifyTextUnits,
  normalizeArchifyDocument,
  truncateArchifyText,
} from "../plugins/renderer/archify/src/normalize.ts";

const ADR_0008_TITLE =
  "Авторизация CLI и MCP: Auth/AuthStore, единый владелец auth\\_* и закрытие наследования прав хоста";
const ADR_0008_PATH = "docs/wiki/alx-5286/adr-0008.md";
const LONG_PATH =
  "docs/wiki/alx-5286/architecture/decisions/very-long-nested-folder/adr-0008-auth-and-authstore-ownership-details.md";
const VERY_LONG_CYRILLIC =
  "Очень длинный кириллический заголовок архитектурного решения про auth\\_* и AuthStore с кучей спецсимволов / деталей\nи переносом строки";

const SUPPORTED_BRAND = "anthropic";

const TEXT_CLASSES: ReadonlyArray<readonly [string, (len: number) => string]> = [
  ["ascii", (len) => "A".repeat(len)],
  ["cyrillic", (len) => "Авторизация_auth\\_*_и_AuthStore ".repeat(Math.ceil(len / 30) + 1).slice(0, len)],
  ["cjk", (len) => "架构文档日本語テスト".repeat(Math.ceil(len / 10) + 1).slice(0, len)],
  ["emoji", (len) => "⚠️".repeat(len)],
  ["path", (len) => `${LONG_PATH}/${"nested_dir/".repeat(Math.ceil(len / 11) + 1)}file.md`.slice(0, len)],
  ["whitespace", (len) => "  строка\nвторая\tтретья   четвёртая  ".repeat(Math.ceil(len / 35) + 1).slice(0, len)],
];

const LENGTHS = [0, 1, 20, 40, 46, 52, 100, 500] as const;

interface LayoutCase {
  readonly name: string;
  readonly mode: "auto" | "manual";
  readonly size?: readonly [number, number];
  readonly brand?: string;
}

const LAYOUT_MATRIX: readonly LayoutCase[] = [
  { name: "auto-no-brand", mode: "auto" },
  { name: "auto-brand", mode: "auto", brand: SUPPORTED_BRAND },
  { name: "manual-default-no-brand", mode: "manual" },
  { name: "manual-default-brand", mode: "manual", brand: SUPPORTED_BRAND },
  { name: "explicit-20x64", mode: "manual", size: [20, 64] },
  { name: "explicit-80x64", mode: "manual", size: [80, 64] },
  { name: "explicit-120x64", mode: "manual", size: [120, 64] },
  { name: "explicit-120x64-brand", mode: "manual", size: [120, 64], brand: SUPPORTED_BRAND },
  { name: "explicit-200x64", mode: "manual", size: [200, 64] },
  { name: "explicit-220x68", mode: "manual", size: [220, 68] },
  { name: "explicit-256x64", mode: "manual", size: [256, 64] },
  { name: "explicit-256x64-brand", mode: "manual", size: [256, 64], brand: SUPPORTED_BRAND },
];

const NARROW_DOC: Record<string, JsonValue> = {
  schema_version: 1,
  diagram_type: "architecture",
  meta: { title: "Narrow widths", subtitle: "4 nodes", locale: "ru", output: "diagram.html" },
  components: [
    { id: "w10", type: "backend", label: "A", sublabel: "abcdefghij", tag: "tag123456", pos: [0, 0], size: [10, 64] },
    { id: "w12", type: "backend", label: "AB", sublabel: "abcdefghij", tag: "日本語", pos: [80, 0], size: [12, 64] },
    {
      id: "w20",
      type: "backend",
      label: "A",
      sublabel: "long_ascii_sublabel",
      tag: "long_tag_value",
      pos: [160, 0],
      size: [20, 64],
    },
    {
      id: "w20_cjk",
      type: "backend",
      label: "日本語テスト",
      sublabel: "日本語テスト",
      tag: "架构文档",
      pos: [240, 0],
      size: [20, 64],
    },
  ],
  connections: [],
};

test("ADR-0008 long title and wiki path render via buildAroundArchify + renderArchifyDocument", async () => {
  const source = buildAroundArchify(ADR_0008_TITLE, "ADR-0008", [
    {
      direction: "out",
      label: "Документы",
      count: 2,
      items: [
        { id: "doc:adr-0008", label: ADR_0008_PATH },
        { id: "doc:long", label: LONG_PATH },
      ],
    },
  ]);

  const doc = JSON.parse(source) as Record<string, JsonValue> & {
    components: Array<{ id: string; label: string; explanation?: string }>;
  };
  const center = doc.components.find((c) => c.id === "center");
  assert.ok(center);
  assert.ok(center.label.endsWith("…"));
  assert.equal(center.explanation, ADR_0008_TITLE);

  const rendered = await renderArchifyDocument(doc, { timeoutMs: 15_000 });
  assert.match(rendered.svg ?? "", /<svg\b/);
  assert.match(rendered.svg ?? "", /Авторизация CLI/);
  assert.match(rendered.svg ?? "", /adr-0008\.md/);
});

test("defensive normalizer prevents component-label/sublabel/tag overflow for raw documents", async () => {
  const rawDoc: Record<string, JsonValue> = {
    schema_version: 1,
    diagram_type: "architecture",
    layout: { mode: "auto" },
    meta: { title: "Raw overflow test", subtitle: "2 nodes", locale: "ru", output: "diagram.html" },
    components: [
      { id: "c1", type: "cloud", label: ADR_0008_TITLE },
      {
        id: "c2",
        type: "backend",
        label: VERY_LONG_CYRILLIC,
        sublabel: `${LONG_PATH} / ${ADR_0008_TITLE}`,
        tag: `tag_${"x".repeat(90)}`,
      },
    ],
    connections: [{ id: "e0", from: "c1", to: "c2", route: "auto" }],
  };

  const normalized = normalizeArchifyDocument(rawDoc) as {
    components: Array<{ id: string; label: string; sublabel?: string; tag?: string; explanation?: string }>;
  };
  const [first, second] = normalized.components;
  assert.ok(first && second);
  assert.ok(first.label.endsWith("…"));
  assert.equal(first.explanation, ADR_0008_TITLE);
  assert.ok(archifyTextUnits(second.label) <= AUTO_COMPONENT_MAX_LABEL_UNITS);
  assert.ok(archifyTextUnits(second.sublabel ?? "") <= AUTO_COMPONENT_MAX_SUBLABEL_UNITS);
  assert.ok(archifyTextUnits(second.tag ?? "") <= AUTO_COMPONENT_MAX_SUBLABEL_UNITS);

  const rendered = await renderArchifyDocument(rawDoc, { timeoutMs: 15_000 });
  assert.match(rendered.svg ?? "", /<svg\b/);
});

function assertFieldUnits(
  byId: ReadonlyMap<string, { id: string; label: string; sublabel?: string; tag?: string }>,
  id: string,
  field: "label" | "sublabel" | "tag",
  maxUnits: number,
): void {
  const value = byId.get(id)?.[field] ?? "";
  assert.ok(archifyTextUnits(value) <= maxUnits, `${id}.${field} exceeded ${String(maxUnits)} units: ${value}`);
}

test("narrow explicit components fit label/sublabel/tag strictly within available width", async () => {
  const normalized = normalizeArchifyDocument(NARROW_DOC) as {
    components: Array<{ id: string; label: string; sublabel?: string; tag?: string }>;
  };
  const byId = new Map(normalized.components.map((c) => [c.id, c]));
  assert.equal(byId.get("w10")?.sublabel, undefined);
  assert.equal(byId.get("w10")?.tag, undefined);
  assertFieldUnits(byId, "w12", "sublabel", 1);
  assertFieldUnits(byId, "w12", "tag", 1);
  assertFieldUnits(byId, "w20", "sublabel", 3);
  assertFieldUnits(byId, "w20", "tag", 3);
  assertFieldUnits(byId, "w20_cjk", "label", 4);
  assertFieldUnits(byId, "w20_cjk", "sublabel", 3);

  const rendered = await renderArchifyDocument(NARROW_DOC, { timeoutMs: 15_000 });
  assert.match(rendered.svg ?? "", /<svg\b/);
});

test("auto-sized component with supported brand caps label units to avoid brand rail overflow", async () => {
  const unbreakable = "X".repeat(120);
  const rawDoc: Record<string, JsonValue> = {
    schema_version: 1,
    diagram_type: "architecture",
    layout: { mode: "auto" },
    meta: { title: "Brand rail test", subtitle: "1 node", locale: "ru", output: "diagram.html" },
    components: [
      {
        id: "branded",
        type: "backend",
        brand: SUPPORTED_BRAND,
        label: unbreakable,
        sublabel: LONG_PATH,
        tag: `tag_${"y".repeat(90)}`,
      },
    ],
    connections: [],
  };

  const normalized = normalizeArchifyDocument(rawDoc) as {
    components: Array<{ id: string; label: string; explanation?: string }>;
  };
  const branded = normalized.components[0];
  assert.ok(branded);
  assert.ok(branded.label.endsWith("…"));
  assert.ok(archifyTextUnits(branded.label) <= AUTO_COMPONENT_BRAND_MAX_LABEL_UNITS);
  assert.equal(branded.explanation, unbreakable);

  const rendered = await renderArchifyDocument(rawDoc, { timeoutMs: 15_000 });
  assert.match(rendered.svg ?? "", /<svg\b/);
});

function buildMatrixDocument(layoutCase: LayoutCase): Record<string, JsonValue> {
  const sampleTexts = TEXT_CLASSES.flatMap(([cls, make]) =>
    LENGTHS.filter((len) => len > 0).map((len) => ({ key: `${cls}_${String(len)}`, text: make(len) })),
  );
  const cellW = (layoutCase.size?.[0] ?? 260) + 40;
  const components = sampleTexts.map(({ key, text }, index) => ({
    id: `n_${key}`,
    type: index % 2 === 0 ? "backend" : "cloud",
    label: text.trim() ? text : "ok",
    sublabel: text,
    tag: text,
    ...(layoutCase.brand ? { brand: layoutCase.brand } : {}),
    ...(layoutCase.mode === "manual" ? { pos: [(index % 6) * cellW, Math.floor(index / 6) * 120] } : {}),
    ...(layoutCase.size ? { size: [...layoutCase.size] } : {}),
  }));
  return {
    schema_version: 1,
    diagram_type: "architecture",
    ...(layoutCase.mode === "auto" ? { layout: { mode: "auto" } } : {}),
    meta: {
      title: `Matrix ${layoutCase.name}`,
      subtitle: `${String(components.length)} nodes`,
      locale: "ru",
      output: "diagram.html",
    },
    components,
    connections: [],
  };
}

function assertAutoBounds(layoutCase: LayoutCase, doc: Record<string, JsonValue>): void {
  if (layoutCase.mode !== "auto" || layoutCase.size) return;
  const normalized = normalizeArchifyDocument(doc) as {
    components: Array<{ id: string; label: string; sublabel?: string; tag?: string }>;
  };
  const cap = layoutCase.brand ? AUTO_COMPONENT_BRAND_MAX_LABEL_UNITS : AUTO_COMPONENT_MAX_LABEL_UNITS;
  for (const c of normalized.components) {
    assert.ok(archifyTextUnits(c.label) <= cap, `${layoutCase.name} ${c.id} label too wide`);
    assert.ok(archifyTextUnits(c.sublabel ?? "") <= AUTO_COMPONENT_MAX_SUBLABEL_UNITS);
    assert.ok(archifyTextUnits(c.tag ?? "") <= AUTO_COMPONENT_MAX_SUBLABEL_UNITS);
  }
}

test("matrix: all layout modes, explicit sizes, brands, text classes, and lengths render without overflow", async () => {
  for (const layoutCase of LAYOUT_MATRIX) {
    const doc = buildMatrixDocument(layoutCase);
    assertAutoBounds(layoutCase, doc);
    const rendered = await renderArchifyDocument(doc, { timeoutMs: 25_000 });
    assert.match(rendered.svg ?? "", /<svg\b/, `Failed to render matrix case ${layoutCase.name}`);
  }
}, 120_000);

test("buildArchitectureDocument fits long labels, sublabels, and fullwidth text inside fixed 200x64 boxes", async () => {
  const doc = buildArchitectureDocument(
    [
      { id: "n1", kind: "doc", label: ADR_0008_TITLE, title: LONG_PATH },
      {
        id: "n2",
        kind: "doc",
        label: "日本語テスト長いラベル文字列あいうえおかきくけこさしすせそ",
        title: VERY_LONG_CYRILLIC,
      },
    ],
    [{ from: "n1", to: "n2", label: "refs" }],
    "Fixed size test",
    "ru",
  );
  const rendered = await renderArchifyDocument(doc, { timeoutMs: 15_000 });
  assert.match(rendered.svg ?? "", /<svg\b/);
});

test("truncateArchifyText preserves short labels, handles maxUnits<=1, and respects fullwidth text units", () => {
  assert.equal(truncateArchifyText(ADR_0008_PATH, 46), ADR_0008_PATH);
  assert.equal(truncateArchifyText("", 46), "");
  assert.equal(truncateArchifyText("abcdef", 0), "");
  assert.equal(truncateArchifyText("abcdef", 1), "…");
  assert.ok(archifyTextUnits(truncateArchifyText("abcdef", 1)) <= 1);
  assert.equal(truncateArchifyText("abcdefghij", 3), "ab…");
  const cjk = truncateArchifyText("日本語テスト長いラベル文字列あいうえおかきくけこさしすせそ", 20);
  assert.ok(cjk.endsWith("…"));
  assert.ok(archifyTextUnits(cjk) <= 20);
});

const UNUSED_NORMALIZE_ENGINE = [
  'import { writeFileSync } from "node:fs";',
  'import { join } from "node:path";',
  'import { normalizeArchifyDocument } from "./normalize.ts";',
  "export function run(folder: string, document: Record<string, unknown>) {",
  '  const input = join(folder, "document.json");',
  "  normalizeArchifyDocument(document);",
  "  writeFileSync(input, JSON.stringify(document));",
  "}",
  "",
].join("\n");

const ALIASED_NORMALIZE_ENGINE = [
  'import { writeFileSync } from "node:fs";',
  'import { join } from "node:path";',
  'import { normalizeArchifyDocument } from "./normalize.ts";',
  "export function run(folder: string, document: Record<string, unknown>) {",
  '  const input = join(folder, "document.json");',
  "  const normalized = normalizeArchifyDocument(document);",
  "  writeFileSync(input, JSON.stringify(normalized));",
  "}",
  "",
].join("\n");

test("archify-normalize gate passes on repo and flags unused-result and vendor bypass fixtures", () => {
  const root = path.resolve(import.meta.dir, "..");
  assert.deepEqual(checkArchifyNormalize(root, walkFiles(root, TS_EXTS)), []);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "alx-5721-gate-"));
  try {
    const engineDir = path.join(tmp, "plugins/renderer/archify/src");
    const otherDir = path.join(tmp, "apps/demo");
    fs.mkdirSync(engineDir, { recursive: true });
    fs.mkdirSync(otherDir, { recursive: true });
    const enginePath = path.join(engineDir, "engine.ts");

    fs.writeFileSync(enginePath, UNUSED_NORMALIZE_ENGINE);
    fs.writeFileSync(path.join(otherDir, "bypass.ts"), 'export const s = "render-architecture.mjs";\n');
    const unusedViolations = checkArchifyNormalize(tmp, [
      "plugins/renderer/archify/src/engine.ts",
      "apps/demo/bypass.ts",
    ]);
    assert.ok(unusedViolations.some((v) => v.file === "plugins/renderer/archify/src/engine.ts"));
    assert.ok(unusedViolations.some((v) => v.file === "apps/demo/bypass.ts"));

    fs.writeFileSync(enginePath, ALIASED_NORMALIZE_ENGINE);
    assert.deepEqual(checkArchifyNormalize(tmp, ["plugins/renderer/archify/src/engine.ts"]), []);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
