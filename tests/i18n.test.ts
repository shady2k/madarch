import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runI18n } from "../gates/i18n.ts";

function scan(
  source: string,
  dictionaries: Record<string, Record<string, string>> = { en: { title: "Title" }, ru: { title: "Заголовок" } },
  category = "preset",
) {
  const root = mkdtempSync(join(tmpdir(), "madarch-i18n-"));
  try {
    const dir = join(root, "plugins", category, "example");
    mkdirSync(join(dir, "src"), { recursive: true });
    mkdirSync(join(dir, "locales"));
    writeFileSync(join(dir, "src/browser.tsx"), source);
    for (const [language, dictionary] of Object.entries(dictionaries)) {
      writeFileSync(join(dir, `locales/${language}.json`), JSON.stringify(dictionary));
    }
    return runI18n(root).map(({ rule }) => rule);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("accepts paired dictionaries and rejects missing translations or dynamic keys", () => {
  expect(scan('const title = t("title");')).toEqual([]);
  expect(scan('const title = t("unknown");')).toEqual(["i18n/missing-key", "i18n/missing-key"]);
  expect(scan("const title = t(dynamic);")).toEqual(["i18n/unreadable-call"]);
});

test("accepts translated presentation and rejects hardcoded preset and JSX text", () => {
  expect(scan('const TITLE = t("title"); const x = <input title={t("title")} />;')).toEqual([]);
  const violations = scan(
    'const TITLE = "Система управления продуктом"; const x = <p title="X" aria-label="Y"><input placeholder="Z" />Raw</p>;',
  );
  expect(violations).toEqual(Array<string>(5).fill("i18n/hardcoded"));
});

test("fails when the scan finds no plugin source", () => {
  const root = mkdtempSync(join(tmpdir(), "madarch-i18n-empty-"));
  try {
    expect(runI18n(root).map(({ rule }) => rule)).toEqual(["i18n/empty-scan"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("requires both shipped languages and parity for keys used indirectly", () => {
  for (const language of ["en", "ru"]) {
    expect(scan('t("title")', { [language]: { title: "Title" } })).toContain("i18n/missing-key");
  }
  const en = { title: "Title", "value-todo": "To do" };
  const ru = { title: "Заголовок", "value-todo": "К выполнению" };
  expect(scan('t("title")', { en, ru })).toEqual([]);
  expect(scan('t("title")', { en, ru: { title: ru.title } })).toEqual(["i18n/dictionary-parity"]);
  expect(scan('t("title")', { en: { title: en.title }, ru })).toEqual(["i18n/dictionary-parity"]);
  expect(scan('t("title")', { en, ru, "fr-CA": { title: "Titre" } })).toEqual(["i18n/dictionary-parity"]);
});

test("uses each locale's plural categories", () => {
  const en = { records_one: "Record", records_other: "Records" };
  const ru = { records_one: "Запись", records_few: "Записи", records_many: "Записей", records_other: "Записи" };
  const source = 't("records", { count: 3 })';
  expect(scan(source, { en, ru })).toEqual([]);
  for (const form of ["records_few", "records_many"] as const) {
    expect(scan(source, { en, ru: { ...ru, [form]: "" } })).toEqual(["i18n/dictionary-parity", "i18n/missing-key"]);
  }
});

test("checks fallback expressions, empty states and preset tuple labels", () => {
  const translated = 'const ENTITY_SPECS = [["task", t("title")]]; <View emptyMessage={value ?? t("title")} />;';
  expect(scan(translated)).toEqual([]);
  const raw =
    'const ENTITY_SPECS = [["task", "Tasks"]]; <View emptyMessage={value || "Empty"} title={value ?? "Title"} />;';
  expect(scan(raw)).toEqual(Array<string>(3).fill("i18n/hardcoded"));
});

test("requires en/ru title locales in operation metadata (negative fixture)", () => {
  const valid = `export const op = {
    name: "sample.run",
    description: desc,
    locales: { en: { title: "Run sample" }, ru: { title: "Запуск примера" } },
    permission: "sample.write",
    inputSchema: schema,
    handler: async () => ({}),
  };`;
  const missing = `export const op = {
    name: "sample.run",
    description: desc,
    permission: "sample.write",
    inputSchema: schema,
    handler: async () => ({}),
  };`;
  const partial = `export const op = {
    name: "sample.run",
    description: desc,
    locales: { en: { title: "Run sample" }, ru: { title: "   " } },
    permission: "sample.write",
    inputSchema: schema,
    handler: async () => ({}),
  };`;
  expect(scan(valid)).toEqual([]);
  expect(scan(missing)).toEqual(["i18n/missing-operation-locales"]);
  expect(scan(partial)).toEqual(["i18n/missing-operation-locales"]);
  expect(scan(valid.replace("Запуск примера", "sample.run"))).toEqual(["i18n/missing-operation-locales"]);
});

test("requires en/ru title locales in apps/ operation metadata (negative fixture)", () => {
  const root = mkdtempSync(join(tmpdir(), "madarch-i18n-app-"));
  try {
    const dir = join(root, "apps/madarch/src");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "example.ts"),
      `export const op = { name: "app.preview", description: "Preview", permission: "diagram.read", handler: async () => ({}) };`,
    );
    expect(runI18n(root).map(({ rule }) => rule)).toContain("i18n/missing-operation-locales");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("requires every entity label in both owner dictionaries, including keys missing from both", () => {
  const source = `export const schema = {
    fields: { authoredBy: { type: "text" }, status: { enum: ["proposed"] } },
    relations: { out: ["authoredBy"], in: [] },
  } as const;`;
  const en: Record<string, string> = {
    "field-authoredBy": "Author",
    "field-status": "Status",
    "value-proposed": "Proposed",
    "rel-authoredBy:forward": "Authored by",
    "rel-authoredBy:inverse": "Author of",
  };
  const ru = {
    "field-authoredBy": "Автор",
    "field-status": "Состояние",
    "value-proposed": "Предложено",
    "rel-authoredBy:forward": "Автор",
    "rel-authoredBy:inverse": "Автор работ",
  };
  expect(scan(source, { en, ru }, "entity")).toEqual([]);
  for (const key of Object.keys(en)) {
    const without = (dictionary: Record<string, string>) =>
      Object.fromEntries(Object.entries(dictionary).filter(([name]) => name !== key));
    expect(scan(source, { en: without(en), ru: without(ru) }, "entity")).toEqual([
      "i18n/missing-entity-label",
      "i18n/missing-entity-label",
    ]);
  }
});

test("rejects missing translations in non-entity plugin calls even when both dictionaries omit the key", () => {
  const cases = ["via-automation:manual", "outcome-committed", "actor-kind-agent", "generic-page-label"];
  for (const key of cases) {
    expect(scan(`t(${JSON.stringify(key)});`, { en: {}, ru: {} }, "page")).toEqual([
      "i18n/missing-key",
      "i18n/missing-key",
    ]);
  }
});

test("requires both the topic title and description in the event owner's dictionaries", () => {
  const source = `
    import en from "../locales/en.json";
    import ru from "../locales/ru.json";
    localizedEvent("demo.updated", { en, ru });
  `;
  const locales = {
    en: { "demo.updated.title": "Updated", "demo.updated.description": "A record changed" },
    ru: { "demo.updated.title": "Изменено", "demo.updated.description": "Запись изменена" },
  };
  expect(scan(source, locales, "storage")).toEqual([]);
  for (const field of ["title", "description"]) {
    const key = `demo.updated.${field}`;
    const missing = Object.fromEntries(
      Object.entries(locales).map(([lang, entries]) => [lang, { ...entries, [key]: "" }]),
    );
    expect(scan(source, missing, "storage")).toContain("i18n/missing-event-locales");
  }
  expect(scan('const event = { slot: "event", id: "demo.updated" };', locales, "storage")).toContain(
    "i18n/missing-event-locales",
  );
});

test("requires en and ru titles on every inline slot event declaration", () => {
  const valid = `const event = {
    slot: "event",
    id: "demo.updated",
    locales: { en: { title: "Updated" }, ru: { title: "Изменено" } },
  };`;
  expect(scan(valid, {}, "storage")).toEqual([]);
  expect(scan(valid.replace(', ru: { title: "Изменено" }', ""), {}, "storage")).toContain("i18n/missing-event-locales");
  for (const text of ["   ", "demo.updated", "demo.updated.title", "Название недоступно"]) {
    expect(scan(valid.replace("Изменено", text), {}, "storage")).toContain("i18n/missing-event-locales");
  }
});

test("rejects single-brace interpolation placeholders and accepts double-brace placeholders", () => {
  const valid = {
    en: { title: "Title", range: "Lines {{from}}–{{to}} of {{total}}" },
    ru: { title: "Заголовок", range: "Строки {{from}}–{{to}} из {{total}}" },
  };
  expect(scan('t("range", { from: 1, to: 10, total: 20 })', valid)).toEqual([]);

  const invalid = {
    en: { title: "Title", range: "Lines {from}–{to} of {total}" },
    ru: { title: "Заголовок", range: "Строки {from}–{to} из {total}" },
  };
  expect(scan('t("range", { from: 1, to: 10, total: 20 })', invalid)).toEqual([
    "i18n/single-brace-placeholder",
    "i18n/single-brace-placeholder",
  ]);
  const mixed = {
    en: { title: "Title", note: "Original size: {{size}} ({unit})" },
    ru: { title: "Заголовок", note: "Исходный размер: {{size}} ({{unit}})" },
  };
  expect(scan('t("note", { size: 1, unit: "KB" })', mixed)).toEqual(["i18n/single-brace-placeholder"]);
});
