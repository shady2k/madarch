import { expect, test } from "bun:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { JsonValue } from "../packages/contracts/object/src/index.ts";
import type {
  UiActionBindingProps,
  UiBadgeProps,
  UiBreadcrumbProps,
  UiCollectionMessageProps,
  UiCollectionViewProps,
  UiComponentContext,
  UiFieldHeadingProps,
  UiObjectBinding,
  UiObjectModel,
  UiPageHeaderProps,
  UiRecordHeaderProps,
  UiRecordSummaryProps,
} from "../packages/contracts/ui/src/index.ts";
import { PropertiesRegion } from "../plugins/page/object/src/regions.tsx";
import { CatalogTypePage } from "../plugins/page/catalog/src/type-page.tsx";
import { FieldsView } from "../plugins/ui/collection-view/src/fields.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import InlineContent from "../plugins/ui/inline-content/src/browser.tsx";
import ReadingLayout from "../plugins/ui/reading-layout/src/browser.tsx";
import RelationRail from "../plugins/ui/relation-rail/src/browser.tsx";
import Typography from "../plugins/ui/typography/src/browser.tsx";
import SchemaViewPlugin from "../plugins/ui/schema-view/src/browser.tsx";
import TypeDefinitionPlugin from "../plugins/ui/type-definition/src/browser.tsx";
import { fixtureComponent, fixtureProps, fixtureUiContext } from "../test-support/ui-fixture-component.ts";

const asStr = (value: JsonValue | undefined): string => (typeof value === "string" ? value : "");

const catalogEntry = {
  pluginId: "task",
  enabled: true,
  listOp: "task.list",
  prefix: "task",
  label: "Task",
  areaId: "work",
  areaLabel: "Work",
  areaOrder: 1,
  openLabel: "Open",
  section: "work",
  about: "Task type",
  fields: [{ name: "title", label: "Title", kind: "text" }],
  relations: [],
  schemaDiagram: "",
  queryHref: "#object/task/list",
};

function catalogContext(): UiComponentContext {
  return fixtureUiContext(
    {
      "ui.record-header": fixtureProps<UiRecordHeaderProps>((p) =>
        createElement("header", { "data-record-header": p.title, "data-trail": JSON.stringify(p.trail) }, p.actions),
      ),
      "ui.action-binding": fixtureProps<UiActionBindingProps>((p) =>
        createElement("a", { "data-action-binding": p.href ?? "" }, p.label),
      ),
      "ui.field-heading": () => createElement("span"),
      "ui.collection-message": fixtureProps<UiCollectionMessageProps>((p) =>
        createElement("p", { "data-collection-message": p.kind ?? "" }, p.text),
      ),
      "ui.collection-view": fixtureProps<UiCollectionViewProps>((p) =>
        createElement(
          "div",
          { "data-collection": p.fieldHeading?.testId ?? "", "data-presentation": p.presentation ?? "" },
          ...p.data.rows.map((row, index) =>
            createElement("div", {
              key: index,
              "data-row": `${asStr(row.label)}:${asStr(row.kind)}:${asStr(row.name)}`,
            }),
          ),
        ),
      ),
      "ui.page-header": fixtureProps<UiPageHeaderProps>((p) => createElement("h2", { "data-section": p.title })),
      "ui.badge": fixtureProps<UiBadgeProps>((p) => createElement("span", { "data-badge": "outline" }, p.children)),
      "ui.button": fixtureComponent(ButtonPlugin),
      "ui.definition-list": () => createElement("dl"),
      "ui.icon": fixtureComponent(IconPlugin),
      "ui.tabs": () => createElement("nav", { "data-tabs": "1" }),
      "ui.type-authoring-guide": () => createElement("section", { "data-authoring-guide": "1" }),
      "ui.breadcrumb": fixtureProps<UiBreadcrumbProps>((p) =>
        createElement("nav", { "data-breadcrumb": JSON.stringify(p.items) }),
      ),
      "ui.inline-content": fixtureComponent(InlineContent),
      "ui.reading-layout": fixtureComponent(ReadingLayout),
      "ui.relation-rail": fixtureComponent(RelationRail),
      "ui.typography": fixtureComponent(Typography),
      "ui.schema-view": fixtureComponent(SchemaViewPlugin),
      "ui.type-definition": fixtureComponent(TypeDefinitionPlugin),
    },
    { instanceId: "migration-test", pages: [] },
  );
}

test("catalog type page assembles header, fields and action through record plugins", () => {
  const context = catalogContext();
  const html = renderToStaticMarkup(createElement(CatalogTypePage, { context, entry: catalogEntry }));
  expect(html).toContain('data-record-header="Task"');
  expect(html).toContain('data-testid="type-passport"');
  expect(html).toContain('data-testid="catalog-relation-rail"');
  expect(html).toContain('data-collection="catalog-fields"');
  expect(html).toContain('data-presentation="fields"');
  expect(html).toContain('data-row="Title:text:"');
});

const propertiesModel: UiObjectModel = {
  ref: { entityKind: "task", id: "ALX-5520" },
  owner: "task",
  revision: 1,
  schema: {
    entityType: "task",
    kind: "task",
    bodyFields: [],
    keyFields: ["identifier"],
    titleField: "title",
    fieldRules: { identifier: { type: "text" }, title: { type: "text" }, status: { type: "enum" } },
    acceptsBlocks: false,
  },
  properties: { identifier: "ALX-5520", title: "Record primitives", status: "in_progress" },
  title: "Record primitives",
  body: [],
  relations: [],
};

const propertiesBinding: UiObjectBinding = {
  owner: "task",
  entityKind: "task",
  listOperation: "task.list",
  detail: { operation: "task.get", inputField: "id", idField: "id" },
  canUpdate: false,
  collection: {
    space: "Entities",
    label: "Tasks",
    columns: ["title"],
    locales: { en: { "field-title": "Title" }, ru: {} },
  },
};

function summaryStub(p: UiRecordSummaryProps): ReactElement {
  const items = p.items ?? [];
  return createElement(
    "div",
    { "data-record-summary": p.testId ?? "record-summary" },
    createElement("h2", null, p.title ?? ""),
    ...items.map((item) =>
      createElement(
        "div",
        { key: item.id, "data-summary-item": item.id, "data-item-type": item.type ?? "" },
        `${item.label}:${typeof item.value === "string" ? item.value : ""}`,
      ),
    ),
  );
}

test("object properties region renders record summary with field headings", () => {
  const context = fixtureUiContext({ "ui.record-summary": fixtureProps(summaryStub) });
  const html = renderToStaticMarkup(
    createElement(PropertiesRegion, {
      context,
      model: propertiesModel,
      binding: propertiesBinding,
    }),
  );
  expect(html).toContain('data-region="properties"');
  expect(html).toContain('data-record-summary="record-summary"');
  expect(html).toContain('data-item-type="text"');
  expect(html).toContain("Record primitives");
});

test("collection fields presentation composes field headings for catalog rows", () => {
  const context = fixtureUiContext({
    "ui.field-heading": fixtureProps<UiFieldHeadingProps>((p) =>
      createElement("div", {
        "data-field-heading": asStr(p.label),
        "data-key": asStr(p.name),
        "data-type": asStr(p.type),
      }),
    ),
  });
  const raw: UiCollectionViewProps = {
    presentation: "fields",
    fieldHeading: { labelField: "label", keyField: "name", typeField: "kind", testId: "catalog-fields" },
    data: {
      format: "row-set",
      version: "1.0.0",
      source: { entityKind: "task", id: "migration-fixture" },
      total: 1,
      offset: 0,
      limit: 10,
      rows: [{ id: "title", name: "title", label: "Title", kind: "text" }],
    },
    views: [],
    fields: [],
    state: { search: "", offset: 0, limit: 10, busy: false },
    allowed: [],
    onIntent: () => undefined,
    empty: { title: "No fields", testId: "catalog-fields-empty" },
  };
  const html = renderToStaticMarkup(createElement(FieldsView, { context, raw }));
  expect(html).toContain('data-testid="catalog-fields"');
  expect(html).toContain('data-field-heading="Title"');
  expect(html).toContain('data-key="title"');
  expect(html).toContain('data-type="text"');
  const empty = renderToStaticMarkup(
    createElement(FieldsView, { context, raw: { ...raw, data: { ...raw.data, rows: [] } } }),
  );
  expect(empty).toContain('data-testid="catalog-fields-empty"');
  expect(empty).toContain("No fields");
});
