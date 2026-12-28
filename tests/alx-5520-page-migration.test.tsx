import { expect, test } from "bun:test";
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { UiCollectionViewProps, UiComponentContext, UiObjectModel } from "../packages/contracts/ui/src/index.ts";
import { PropertiesRegion } from "../plugins/page/object/src/regions.tsx";
import { CatalogTypePage } from "../plugins/page/catalog/src/type-page.tsx";
import { FieldsView } from "../plugins/ui/collection-view/src/fields.tsx";
import InlineContent from "../plugins/ui/inline-content/src/browser.tsx";
import Typography from "../plugins/ui/typography/src/browser.tsx";
import SchemaViewPlugin from "../plugins/ui/schema-view/src/browser.tsx";
import TypeDefinitionPlugin from "../plugins/ui/type-definition/src/browser.tsx";

const asStr = (value: unknown, fallback = ""): string => (typeof value === "string" ? value : fallback);

function makeContext(components: Record<string, (props: Record<string, unknown>) => ReactElement>): UiComponentContext {
  return {
    instanceId: "migration-test",
    componentId: "test",
    operations: [],
    signal: new AbortController().signal,
    invoke: () => Promise.resolve({}),
    pages: [],
    hasReactComponent: (id: string) => Object.hasOwn(components, id),
    component: (id: string) => {
      const component = components[id];
      if (!component) throw new Error(`missing stub ${id}`);
      return component;
    },
    renderBlock: () => null,
    renderComponent: () => Promise.resolve(null),
  } as unknown as UiComponentContext;
}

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

function catalogComponents(holder: { context?: UiComponentContext }) {
  const context = () => holder.context as UiComponentContext;
  return {
    "ui.record-header": (p: Record<string, unknown>) =>
      createElement(
        "header",
        { "data-record-header": asStr(p.title), "data-trail": JSON.stringify(p.trail) },
        p.actions as ReactNode,
      ),
    "ui.action-binding": (p: Record<string, unknown>) =>
      createElement("a", { "data-action-binding": asStr(p.href) }, p.label as ReactNode),
    "ui.field-heading": () => createElement("span"),
    "ui.collection-message": (p: Record<string, unknown>) =>
      createElement("p", { "data-collection-message": asStr(p.kind) }, p.text as ReactNode),
    "ui.collection-view": (p: Record<string, unknown>) => {
      const config = p.fieldHeading as { testId?: string } | undefined;
      const data = p.data as { rows?: { name?: string; label?: string; kind?: string }[] };
      return createElement(
        "div",
        { "data-collection": asStr(config?.testId), "data-presentation": asStr(p.presentation) },
        ...(data.rows ?? []).map((row, index) =>
          createElement("div", { key: index, "data-row": `${asStr(row.label)}:${asStr(row.kind)}:${asStr(row.name)}` }),
        ),
      );
    },
    "ui.page-header": (p: Record<string, unknown>) => createElement("h2", { "data-section": asStr(p.title) }),
    "ui.badge": (p: Record<string, unknown>) =>
      createElement("span", { "data-badge": "outline" }, p.children as ReactNode),
    "ui.breadcrumb": (p: Record<string, unknown>) =>
      createElement("nav", { "data-breadcrumb": JSON.stringify(p.items ?? []) }),
    "ui.inline-content": (p: Record<string, unknown>) =>
      createElement(InlineContent, { context: context(), props: p } as never),
    "ui.typography": (p: Record<string, unknown>) =>
      createElement(Typography, { context: context(), props: p } as never),
    "ui.schema-view": (p: Record<string, unknown>) =>
      createElement(SchemaViewPlugin, { context: context(), props: p } as never),
    "ui.type-definition": (p: Record<string, unknown>) =>
      createElement(TypeDefinitionPlugin, { context: context(), props: p } as never),
  };
}

function catalogContext(): UiComponentContext {
  const holder: { context?: UiComponentContext } = {};
  const context = makeContext(catalogComponents(holder));
  holder.context = context;
  return context;
}

test("catalog type page assembles header, fields and action through record plugins", () => {
  const context = catalogContext();
  const html = renderToStaticMarkup(createElement(CatalogTypePage, { context, entry: catalogEntry }));
  expect(html).toContain('data-record-header="Task"');
  expect(html).toContain("Entity catalog");
  expect(html).toContain("#catalog");
  expect(html).toContain('data-action-binding="#object/task/list"');
  expect(html).toContain('data-collection="catalog-fields"');
  expect(html).toContain('data-presentation="fields"');
  expect(html).toContain('data-row="Title:text:title"');
});

const propertiesModel = {
  schema: {
    keyFields: ["identifier"],
    titleField: "title",
    fieldRules: { identifier: { type: "text" }, title: { type: "text" }, status: { type: "enum" } },
    acceptsBlocks: false,
  },
  properties: { identifier: "ALX-5520", title: "Record primitives", status: "in_progress" },
  title: "Record primitives",
  body: [],
  relations: [],
} as unknown as UiObjectModel;

interface SummaryItemStub {
  readonly id: string;
  readonly label: string;
  readonly value: unknown;
  readonly type?: unknown;
}

function summaryStub(p: Record<string, unknown>): ReactElement {
  const items = Array.isArray(p.items) ? (p.items as SummaryItemStub[]) : [];
  return createElement(
    "div",
    { "data-record-summary": asStr(p.testId, "record-summary") },
    createElement("h2", null, asStr(p.title)),
    ...items.map((item) =>
      createElement(
        "div",
        { key: item.id, "data-summary-item": item.id, "data-item-type": asStr(item.type) },
        `${item.label}:${asStr(item.value)}`,
      ),
    ),
  );
}

test("object properties region renders record summary with field headings", () => {
  const context = makeContext({ "ui.record-summary": summaryStub });
  const html = renderToStaticMarkup(
    createElement(PropertiesRegion, {
      context,
      model: propertiesModel,
      binding: {
        owner: "task",
        collection: { label: "Tasks", locales: { en: { "field-title": "Title" }, ru: {} } },
      } as never,
    }),
  );
  expect(html).toContain('data-region="properties"');
  expect(html).toContain('data-record-summary="record-summary"');
  expect(html).toContain('data-item-type="text"');
  expect(html).toContain("Record primitives");
});

test("collection fields presentation composes field headings for catalog rows", () => {
  const context = makeContext({
    "ui.field-heading": (p) =>
      createElement("div", {
        "data-field-heading": asStr(p.label),
        "data-key": asStr(p.name),
        "data-type": asStr(p.type),
      }),
  });
  const raw = {
    presentation: "fields",
    fieldHeading: { labelField: "label", keyField: "name", typeField: "kind", testId: "catalog-fields" },
    data: { rows: [{ id: "title", name: "title", label: "Title", kind: "text" }] },
    empty: { title: "No fields", testId: "catalog-fields-empty" },
  } as unknown as UiCollectionViewProps;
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
