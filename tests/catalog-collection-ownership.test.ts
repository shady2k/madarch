import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { installLocalization, type Localization } from "../packages/contracts/i18n/src/index.ts";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { catalogFieldLabel } from "../plugins/page/catalog/src/field-labels.ts";
import { groupAreas, loadCatalogEntries, matchesQuery, type CatalogEntry } from "../plugins/page/catalog/src/model.ts";
import { entityDescriptors } from "../test-support/entity-descriptors.ts";

const makeI18n = (lang: "en" | "ru"): Localization => ({
  language: () => lang,
  languages: () => ["ru", "en"],
  select: () => undefined,
  subscribe: () => () => undefined,
  translate: (_ns, dicts, key) => dicts[lang]?.[key] ?? dicts.en?.[key] ?? key,
});

const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8")) as Record<string, string>;

void test("catalog dropped migrated owner field-* keys and orphans", () => {
  const catEn = readJson("plugins/page/catalog/locales/en.json");
  assert.equal(Object.keys(catEn).filter((k) => k.startsWith("field-")).length, 0);
  for (const orphan of ["field-category", "field-due_date", "field-severity", "field-term"]) {
    assert.equal(orphan in catEn, false);
  }
  assert.deepEqual(
    Object.keys(catEn).filter((k) => k.startsWith("desc-")),
    [],
  );
  assert.equal(
    Object.keys(catEn).some((k) => k.startsWith("kind-")),
    false,
  );
});

const ownerLocales = (byOwner: ReadonlyMap<string, OperationDescriptor>, owner: string) => {
  const locales = byOwner.get(owner)?.collection?.locales;
  assert.ok(locales, `missing locales for ${owner}`);
  return locales;
};

void test("catalog resolves owner labels with differing translations for the same field ID", async () => {
  const descriptors = await entityDescriptors();
  const byOwner = new Map(descriptors.map((d) => [d.owner, d]));
  const [glossary, requirement] = [ownerLocales(byOwner, "glossary-term"), ownerLocales(byOwner, "requirement")];
  installLocalization(makeI18n("ru"));
  try {
    assert.equal(catalogFieldLabel("glossary-term", glossary, "identifier"), "Ключ");
    assert.equal(catalogFieldLabel("requirement", requirement, "identifier"), "Идентификатор");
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

const registeredWidget = {
  schema: {
    collection: { space: "Registered types", label: "Registered widgets", columns: ["code"] },
    fields: ["code"],
    fieldRules: { code: { type: "timestamp" } },
  },
};

void test("catalog loads type metadata via graph.types and reads owner description", async () => {
  const called: string[] = [];
  const [widget] = WIDGET_OPS;
  assert.ok(widget);
  const ctx: UiComponentContext = {
    instanceId: "test-cat",
    componentId: "page.catalog",
    signal: new AbortController().signal,
    component: () => () => null,
    operations: [
      { ...widget, entityType: "widget" },
      { name: "graph.search", description: "", owner: "graph" },
    ],
    invoke: (name) => {
      called.push(name);
      if (name === "graph.search") return Promise.resolve({ total: 12, items: [{}] });
      return Promise.resolve(registeredWidget);
    },
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
  };
  installLocalization(makeI18n("ru"));
  try {
    const [entry] = await loadCatalogEntries(ctx);
    assert.deepEqual(called.sort(), ["graph.search", "graph.types"]);
    assert.ok(entry);
    assert.equal(entry.count, 12);
    assert.equal(entry.areaLabel, "Registered types");
    assert.equal(entry.label, "Registered widgets");
    assert.equal(entry.about, "Описание виджета");
    assert.deepEqual(entry.fields, [{ name: "code", label: "Код виджета", kind: "Дата" }]);
  } finally {
    installLocalization(undefined);
  }
});

function relationContext(): UiComponentContext {
  return {
    instanceId: "fixture",
    componentId: "page.catalog",
    signal: new AbortController().signal,
    component: () => () => null,
    operations: [],
    invoke: (name) => {
      assert.equal(name, "graph.types");
      return Promise.resolve({
        schema: {
          directedRelations: {
            outgoing: [{ from: "widget", to: "provider", relation: "declares" }],
            inverse: [{ from: "provider", to: "widget", relation: "declares" }],
          },
        },
      });
    },
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
  };
}

void test("catalog groups unconfigured collections by their declared spaces", async () => {
  const [widget] = WIDGET_OPS;
  assert.ok(widget?.collection);
  const other = {
    ...widget,
    name: "other.list",
    collection: { ...widget.collection, space: "Independent", label: "Other widgets" },
  };
  const rows = await loadCatalogEntries({ ...relationContext(), operations: [widget, other] });
  assert.deepEqual(
    groupAreas(rows).map(({ label, items }) => [label, items.map(({ listOp }) => listOp)]),
    [
      ["Independent", ["other.list"]],
      ["Custom", ["widget.list"]],
    ],
  );
});

void test("catalog resolves each direction from the visible collection that owns its labels", async () => {
  const [widget, schemaOp] = WIDGET_OPS;
  assert.ok(widget?.collection && schemaOp);
  const owner = {
    ...widget,
    name: "provider.list",
    owner: "provider",
    collection: {
      ...widget.collection,
      locales: { en: { "rel-declares:forward": "Declares", "rel-declares:inverse": "Declared by" } },
    },
  };
  const context = relationContext();
  for (const operations of [
    [widget, owner, schemaOp],
    [owner, schemaOp, widget],
  ]) {
    const rows = await loadCatalogEntries({ ...context, operations });
    const entry: CatalogEntry | undefined = rows.find((item) => item.listOp === widget.name);
    assert.ok(entry);
    assert.deepEqual(
      entry.relations.map(({ label }) => label),
      ["Declares", "Declared by"],
    );
    assert.ok(matchesQuery(entry, "declared by"));
  }
  const [restricted] = await loadCatalogEntries({ ...context, operations: [widget, schemaOp] });
  assert.deepEqual(
    restricted?.relations.map(({ label }) => label),
    [],
  );
  const [withFallback] = await loadCatalogEntries(
    { ...context, operations: [widget, schemaOp] },
    {},
    new Map([["feature", "Фича"]]),
  );
  assert.ok(withFallback);
});
