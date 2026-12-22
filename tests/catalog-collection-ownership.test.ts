import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { installLocalization, type Localization } from "../packages/contracts/i18n/src/index.ts";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { catalogFieldLabel } from "../plugins/view/catalog/src/field-labels.ts";
import { loadCatalogEntries } from "../plugins/view/catalog/src/model.ts";
import { orderedFieldItems } from "../plugins/view/collection/src/detail-data.ts";
import { ownerFieldLabel } from "../plugins/view/collection/src/messages.ts";
import { projectionCapabilities } from "../plugins/view/collection/src/projection.ts";
import { entityDescriptors } from "../test-support/entity-descriptors.ts";

const makeI18n = (lang: "en" | "ru"): Localization => ({
  language: () => lang,
  languages: () => ["ru", "en"],
  select: () => undefined,
  subscribe: () => () => undefined,
  translate: (_ns, dicts, key) => dicts[lang]?.[key] ?? dicts.en?.[key] ?? key,
});

const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8")) as Record<string, string>;

void test("catalog and collection dropped migrated owner field-* keys and orphans", () => {
  const catEn = readJson("plugins/view/catalog/locales/en.json");
  const colEn = readJson("plugins/view/collection/locales/en.json");
  assert.equal(Object.keys(catEn).filter((k) => k.startsWith("field-")).length, 15);
  assert.equal(Object.keys(colEn).filter((k) => k.startsWith("field-")).length, 6);
  for (const orphan of ["field-category", "field-due_date", "field-severity", "field-term"]) {
    assert.equal(orphan in catEn, false);
    assert.equal(orphan in colEn, false);
  }
  assert.deepEqual(
    Object.keys(catEn).filter((k) => k.startsWith("desc-")),
    ["desc-statement"],
  );
  assert.equal(
    Object.keys(catEn).some((k) => k.startsWith("kind-")),
    false,
  );
  for (const dropped of ["status", "priority", "lines", "bytes", "about-view-status-counts"]) {
    assert.equal(dropped in colEn, false);
  }
});

const ownerLocales = (byOwner: ReadonlyMap<string, OperationDescriptor>, owner: string) => {
  const locales = byOwner.get(owner)?.collection?.locales;
  assert.ok(locales, `missing locales for ${owner}`);
  return locales;
};

void test("catalog and collection resolve owner labels with differing translations for the same field ID", async () => {
  const descriptors = await entityDescriptors();
  const byOwner = new Map(descriptors.map((d) => [d.owner, d]));
  const [glossary, requirement, milestone, task] = [
    ownerLocales(byOwner, "glossary-term"),
    ownerLocales(byOwner, "requirement"),
    ownerLocales(byOwner, "milestone"),
    ownerLocales(byOwner, "task"),
  ];
  installLocalization(makeI18n("ru"));
  try {
    assert.equal(catalogFieldLabel("glossary-term", glossary, "identifier"), "Ключ");
    assert.equal(catalogFieldLabel("requirement", requirement, "identifier"), "Идентификатор");
    assert.equal(ownerFieldLabel("glossary-term", glossary, "identifier"), "Ключ");
    assert.equal(ownerFieldLabel("milestone", milestone, "criterion"), "Критерии готовности");
    assert.equal(ownerFieldLabel("task", task, "createdAt"), "Создано");
  } finally {
    installLocalization(undefined);
  }
});

const WIDGET_OPS: OperationDescriptor[] = [
  {
    name: "widget.list",
    owner: "widget",
    description: "fallback op description",
    collection: {
      space: "Custom",
      label: "Widgets",
      columns: ["title"],
      schemaOperation: "widget.describe",
      locales: {
        en: { description: "Widget description", "field-code": "Widget code" },
        ru: { description: "Описание виджета", "field-code": "Код виджета" },
      },
    },
  },
  { name: "widget.describe", owner: "widget", description: "Describe widget" },
];

void test("catalog loads schema via collection.schemaOperation and reads owner description", async () => {
  const called: string[] = [];
  const ctx: UiComponentContext = {
    instanceId: "test-cat",
    componentId: "view.catalog",
    signal: new AbortController().signal,
    component: () => () => null,
    operations: WIDGET_OPS,
    invoke: (name) => {
      called.push(name);
      return Promise.resolve({ fields: ["code"], fieldRules: { code: { type: "timestamp" } } });
    },
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
  };
  installLocalization(makeI18n("ru"));
  try {
    const [entry] = await loadCatalogEntries(ctx);
    assert.deepEqual(called, ["widget.describe"]);
    assert.ok(entry);
    assert.equal(entry.about, "Описание виджета");
    assert.deepEqual(entry.fields, [{ name: "code", label: "Код виджета", kind: "Дата" }]);
  } finally {
    installLocalization(undefined);
  }
});

void test("collection formats declared timestamp fields from schema without a hardcoded domain list", () => {
  const caps = projectionCapabilities("widget", {
    fieldRules: { releasedOn: { type: "timestamp" }, note: { type: "text" } },
  });
  assert.deepEqual([...caps.dateFields], ["releasedOn"]);
  installLocalization(makeI18n("en"));
  try {
    const items = orderedFieldItems(
      {
        operation: "widget.list",
        prefix: "widget",
        metadata: { label: "W", space: "S", columns: [] },
        canCreate: false,
      },
      { releasedOn: "2026-12-22T10:00:00Z", note: "2026-12-22T10:00:00Z" },
      caps.dateFields,
    );
    const byId = new Map(items.map((item) => [item.id, item.value]));
    assert.notEqual(byId.get("releasedOn"), "2026-12-22T10:00:00Z");
    assert.equal(byId.get("note"), "2026-12-22T10:00:00Z");
  } finally {
    installLocalization(undefined);
  }
});
