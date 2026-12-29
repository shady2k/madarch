import assert from "node:assert/strict";
import { test } from "bun:test";
import { buildAroundArchify } from "../plugins/page/object/src/around-diagram.ts";
import { buildArchitectureDocument } from "../plugins/renderer/archify/src/document.ts";
import { renderArchifyDocument } from "../plugins/renderer/archify/src/engine.ts";
import {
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

  const doc = JSON.parse(source) as {
    components: Array<{ id: string; label: string; explanation?: string }>;
  };
  const center = doc.components.find((c) => c.id === "center");
  assert.ok(center);
  assert.ok(center.label.endsWith("…"));
  assert.equal(center.explanation, ADR_0008_TITLE);

  const rendered = await renderArchifyDocument(doc as unknown as Record<string, unknown>, { timeoutMs: 15_000 });
  assert.match(rendered.svg ?? "", /<svg\b/);
  assert.match(rendered.svg ?? "", /Авторизация CLI/);
  assert.match(rendered.svg ?? "", /adr-0008\.md/);
});

test("defensive normalizer prevents component-label/sublabel/tag overflow for raw documents", async () => {
  const rawDoc: Record<string, unknown> = {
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
  assert.ok(archifyTextUnits(second.label) <= 46);
  assert.ok(archifyTextUnits(second.sublabel ?? "") <= 64);
  assert.ok(archifyTextUnits(second.tag ?? "") <= 64);

  const rendered = await renderArchifyDocument(rawDoc, { timeoutMs: 15_000 });
  assert.match(rendered.svg ?? "", /<svg\b/);
});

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

test("truncateArchifyText preserves short labels and respects fullwidth text units", () => {
  assert.equal(truncateArchifyText(ADR_0008_PATH, 46), ADR_0008_PATH);
  const cjk = truncateArchifyText("日本語テスト長いラベル文字列あいうえおかきくけこさしすせそ", 20);
  assert.ok(cjk.endsWith("…"));
  assert.ok(archifyTextUnits(cjk) <= 20);
});
