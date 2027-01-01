import { captureFixtureUi } from "../test-support/ui-fixture-component.ts";
import { expect, test } from "bun:test";
import path from "node:path";
import { createElement } from "react";
import { uiPluginIds } from "../apps/madarch/src/web-plugins.ts";
import { readBuiltinCatalog } from "../plugins/platform/marketplace/src/catalog.ts";
import { createMarketplaceStorage } from "../plugins/storage/marketplace/src/index.ts";
import CollectionPage from "../plugins/ui/collection-page/src/browser.tsx";
import EntityPage from "../plugins/ui/entity-page/src/browser.tsx";
import EntityWorkspace from "../plugins/ui/entity-workspace/src/browser.tsx";
import SchemaView from "../plugins/ui/schema-view/src/browser.tsx";
import TypeCatalog from "../plugins/ui/type-catalog/src/browser.tsx";
import TypeDefinition from "../plugins/ui/type-definition/src/browser.tsx";
import { createCollectionPage } from "../plugins/ui/collection-page/src/index.ts";
import { createEntityPage } from "../plugins/ui/entity-page/src/index.ts";
import { createEntityWorkspace } from "../plugins/ui/entity-workspace/src/index.ts";
import { createSchemaView } from "../plugins/ui/schema-view/src/index.ts";
import { createTypeCatalog } from "../plugins/ui/type-catalog/src/index.ts";
import { createTypeDefinition } from "../plugins/ui/type-definition/src/index.ts";
import { renderWith } from "../test-support/alx-5525-ui-stubs.tsx";

test("wave 3 plugins publish component slots", () => {
  const cases = [
    [createCollectionPage, "ui.collection-page"],
    [createEntityPage, "ui.entity-page"],
    [createEntityWorkspace, "ui.entity-workspace"],
    [createTypeDefinition, "ui.type-definition"],
    [createSchemaView, "ui.schema-view"],
    [createTypeCatalog, "ui.type-catalog"],
  ] as const;
  for (const [create, id] of cases) {
    const plugin = create();
    const token = plugin.manifest.provides[0];
    if (!token) throw new Error("Missing UI contribution token");
    expect(captureFixtureUi(plugin, token.name)[0]).toMatchObject({
      slot: "component",
      componentId: id,
      framework: "react",
    });
  }
});

test("CollectionPage composes header, modes, tools, navigation and records", () => {
  const html = renderWith(CollectionPage, {
    title: "Catalog",
    titleStyle: "sans",
    badge: createElement("span", null, "12"),
    actions: createElement("a", { "data-actions": "1" }, "Settings"),
    modes: createElement("div", { "data-modes": "1" }),
    tools: createElement("div", { "data-tools": "1" }),
    navigation: createElement("nav", { "data-nav": "1" }),
    records: createElement("div", { "data-records": "1" }),
  });
  expect(html).toContain('data-page-header="Catalog"');
  expect(html).toContain('data-title-style="sans"');
  expect(html).toContain('data-actions="1"');
  expect(html).toContain('data-slot="modes"');
  expect(html).toContain('data-slot="tools"');
  expect(html).toContain('data-slot="navigation"');
  expect(html).toContain('data-records="1"');
});

test("EntityPage separates header, document, properties, relations and tabs", () => {
  const html = renderWith(EntityPage, {
    header: createElement("div", { "data-h": "1" }),
    tabs: createElement("nav", { "data-t": "1" }),
    document: createElement("div", { "data-doc": "1" }),
    properties: createElement("div", { "data-props": "1" }),
    relations: createElement("div", { "data-rel": "1" }),
  });
  expect(html).toContain('data-slot="header"');
  expect(html).toContain('data-slot="tabs"');
  expect(html).toContain('data-slot="document"');
  expect(html).toContain('data-props="1"');
  expect(html).toContain('data-rel="1"');
  expect(html).toContain('data-slot="aside"');
});

test("EntityPage offers both relations navigation controls for an empty card", () => {
  const html = renderWith(EntityPage, {
    document: "Text",
    relations: "No links",
    asideJumpLabel: "To relations (0)",
    asideDisclosure: {
      label: "Relations (0)",
      returnLabel: "Return to reading",
      renderHeader: (control: import("react").ReactNode) => createElement("div", { "data-metadata": "1" }, control),
    },
  });
  expect(html).toContain('data-metadata="1"');
  expect(html).toContain('data-slot="aside"');
  expect(html).toContain("To relations (0) ↓");
  expect(html).toContain("To relations (0) ↓");
  expect(html).toContain("Return to reading");
});

test("EntityWorkspace switches records and definition tabs", () => {
  const base = {
    title: "Tasks",
    trail: ["Home", { label: "Work", href: "#work" }],
    badge: "3",
    actions: createElement("a", { "data-ws-actions": "1" }),
    tabs: [
      { id: "records", label: "Records" },
      { id: "type", label: "Type", href: "#type" },
    ],
    tabsLabel: "Tasks tabs",
    records: createElement("div", { "data-list": "1" }),
    definition: createElement("div", { "data-definition": "1" }),
  };
  const records = renderWith(EntityWorkspace, {
    ...base,
    activeTab: "records",
    lead: createElement("div", { "data-lead": "1" }),
  });
  expect(records).toContain('data-record-header="Tasks"');
  expect(records).toContain('data-ws-actions="1"');
  expect(records).toContain('data-tabs="Tasks tabs"');
  expect(records).toContain('data-active="records"');
  expect(records).toContain('data-lead="1"');
  expect(records).toContain('data-list="1"');
  expect(records.indexOf('data-slot="header"')).toBeLessThan(records.indexOf('data-slot="lead"'));
  expect(records.indexOf('data-slot="lead"')).toBeLessThan(records.indexOf('data-slot="content"'));
  const definition = renderWith(EntityWorkspace, {
    ...base,
    activeTab: "type",
    lead: createElement("div", { "data-lead": "1" }),
  });
  expect(definition).toContain('data-definition="1"');
  expect(definition).not.toContain('data-lead="1"');
  expect(definition).not.toContain('data-list="1"');
});

test("TypeCatalog composes header, settings action, toolbar, navigation and records", () => {
  const html = renderWith(TypeCatalog, {
    title: "Type catalog",
    titleStyle: "sans",
    settingsHref: "#settings",
    settingsLabel: "Settings",
    toolbar: createElement("div", { "data-toolbar": "1" }),
    navigation: createElement("div", { "data-navigation": "1" }),
    records: createElement("div", { "data-records": "1" }),
  });
  expect(html).toContain('data-page-header="Type catalog"');
  expect(html).toContain('href="#settings"');
  expect(html).toContain("Settings");
  expect(html).toContain('data-toolbar="1"');
  expect(html).toContain('data-navigation="1"');
  expect(html).toContain('data-records="1"');
  expect(() => renderWith(TypeCatalog, { title: "Catalog" }, ["ui.page-header"])).toThrow();
});

test("SchemaView renders columns, empty fields and diagram slot", () => {
  const html = renderWith(SchemaView, {
    fieldsTitle: "Properties",
    fields: createElement("div", { "data-fields": "1" }),
    relationsTitle: "Relations",
    relations: createElement("div", { "data-relations": "1" }),
    diagram: "graph TD; A--B",
    diagramTitle: "Schema",
    diagramFormat: "mermaid",
  });
  expect(html).toContain('data-section="Properties"');
  expect(html).toContain('data-fields="1"');
  expect(html).toContain('data-diagram="graph TD; A--B"');
  expect(html).toContain('data-diagram-title="Schema"');
  expect(html).toContain('data-format="mermaid"');
  const empty = renderWith(SchemaView, { fieldsTitle: "Props", relationsTitle: "Rel", emptyFields: "No fields" });
  expect(empty).toContain('data-collection-message="empty"');
  expect(empty).toContain("No fields");
});

test("TypeDefinition composes header, about, schema view and source", () => {
  const html = renderWith(TypeDefinition, {
    title: "Task",
    trail: ["Catalog", { label: "Task", href: "#task" }],
    titleStyle: "sans",
    about: "Task type",
    fieldsTitle: "Fields",
    fields: createElement("div", { "data-fields": "1" }),
    relationsTitle: "Relations",
    relations: createElement("div", { "data-relations": "1" }),
    schemaDiagram: "graph TD; A--B",
    schemaTitle: "Schema",
    source: createElement("div", { "data-source": "1" }),
  });
  expect(html).toContain('data-record-header="Task"');
  expect(html).toContain('data-inline="Task type"');
  expect(html).toContain('data-schema-view="Fields"');
  expect(html).toContain('data-diagram="graph TD; A--B"');
  expect(html).toContain('data-source="1"');
  expect(() =>
    renderWith(TypeDefinition, { title: "Task", fieldsTitle: "Fields", fields: createElement("span", null, "F") }, [
      "ui.schema-view",
      "ui.record-header",
    ]),
  ).toThrow();
});

test("wave 3 template slot defaults resolve to builtin catalog ids", () => {
  const root = path.resolve(import.meta.dirname, "../plugins");
  const snapshot = readBuiltinCatalog(root, createMarketplaceStorage().storage);
  const providers = new Map(
    snapshot.plugins.flatMap((item) => (item.provides ?? []).map(({ name }) => [name, item.id] as const)),
  );
  const slots = [
    "ui.page-header",
    "ui.collection-message",
    "ui.record-header",
    "ui.tabs",
    "ui.button",
    "ui.diagram-frame",
    "ui.schema-view",
    "ui.inline-content",
    "ui.typography",
    "ui.collection-tools",
    "ui.collection-actions",
    "ui.collection-view",
    "ui.field-heading",
    "ui.action-binding",
    "ui.badge",
    "ui.plugin-directory",
    "ui.plugin-switch",
    "ui.card",
    "ui.alert",
    "ui.dropdown-menu",
    "ui.tooltip",
    "ui.collection-page",
    "ui.type-catalog",
    "ui.type-definition",
    "ui.entity-page",
    "ui.entity-workspace",
  ];
  for (const slot of slots) expect(uiPluginIds.get(slot)).toBe(providers.get(slot));
});
