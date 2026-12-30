import assert from "node:assert/strict";
import { expect, test } from "bun:test";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { UiComponentContext, UiSchemaViewProps } from "../packages/contracts/ui/src/index.ts";
import { schemaView, type EntitySchema } from "../packages/entity-runtime/src/schema.ts";
import { loadCatalogEntries } from "../plugins/page/catalog/src/model.ts";
import { CatalogTypePage } from "../plugins/page/catalog/src/type-page.tsx";
import SchemaView from "../plugins/ui/schema-view/src/browser.tsx";

function fixture(prefix: string, relations: EntitySchema["relations"]) {
  return schemaView({
    prefix,
    kind: prefix,
    catalogId: prefix,
    menu: prefix,
    title: prefix,
    titleField: "title",
    key: ["title"],
    fields: { title: { type: "text" } },
    relations,
  });
}

const schemas = new Map([
  [
    "widget",
    fixture("widget", {
      out: ["checks", "reviews"],
      in: ["contains"],
      exact: [
        {
          relation: "checks",
          to: "report",
          labels: { en: ["Checks", "Checked by"], ru: ["Проверяет", "Проверяется"] },
        },
        {
          relation: "reviews",
          to: "report",
          labels: { en: ["Reviews", "Reviewed by"], ru: ["Оценивает", "Оценивается"] },
        },
        { relation: "checks", to: "note", labels: { en: ["Checks", "Checked by"], ru: ["Проверяет", "Проверяется"] } },
      ],
      endpoints: { checks: [["widget"], ["report", "note", "folder"]] },
      required: { checks: { target: "report", count: 1 } },
      managed: ["checks"],
      keyOnly: ["reviews"],
    }),
  ],
  ["report", fixture("report", { in: ["checks", "reviews"], out: [] })],
  ["note", fixture("note", { in: ["checks"], out: [] })],
  [
    "folder",
    fixture("folder", {
      in: ["checks"],
      out: ["contains"],
      exact: [
        {
          relation: "contains",
          to: "widget",
          labels: { en: ["Contains", "Contained in"], ru: ["Содержит", "Входит в"] },
        },
      ],
    }),
  ],
]);
const labels = new Map([
  ["widget", "Widgets"],
  ["report", "Reports"],
  ["note", "Notes"],
  ["folder", "Folders"],
]);

function fixtureContext(): UiComponentContext {
  const context: UiComponentContext = {
    instanceId: "fixture",
    componentId: "page.catalog",
    signal: new AbortController().signal,
    operations: [...schemas.keys()].flatMap((prefix) => [
      {
        name: `${prefix}.list`,
        owner: prefix,
        description: "",
        collection: {
          space: "Fixture",
          columns: ["title"],
          label: labels.get(prefix) ?? prefix,
          schemaOperation: `${prefix}.schema`,
        },
      },
      { name: `${prefix}.schema`, owner: prefix, description: "" },
    ]),
    invoke: (name) => Promise.resolve(schemas.get(name.slice(0, -7))),
    hasReactComponent: (id) => id === "ui.schema-view" || id === "ui.diagram-frame",
    component: ((id: string) => {
      if (id === "ui.schema-view") return (props: UiSchemaViewProps) => createElement(SchemaView, { context, props });
      if (id === "ui.diagram-frame")
        return ({ source }: { source: string }) => createElement("pre", { id: "diagram-source" }, source);
      if (id === "ui.card") return ({ content }: { content: ReactNode }) => createElement("div", null, content);
      return ({ children }: { children: ReactNode }) => createElement("span", null, children);
    }) as UiComponentContext["component"],
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
  };
  return context;
}

test("the type panel and SchemaView share exact directional relations", async () => {
  const context = fixtureContext();
  const entry = (await loadCatalogEntries(context)).find(({ prefix }) => prefix === "widget");
  assert.ok(entry);
  const html = renderToStaticMarkup(createElement(CatalogTypePage, { context, entry }));
  const [panel, diagram] = html.split('<pre id="diagram-source">');
  expect(panel).toContain("Checks · Reports");
  expect(panel).toContain("Reviews · Reports");
  expect(panel).toContain("Checks · Notes");
  expect(panel).toContain("Contained in · Folders");
  expect(panel).not.toContain("Checks · Folders");
  expect(panel?.match(/>Required</g)).toHaveLength(1);
  expect(panel?.match(/>Managed</g)).toHaveLength(2);
  expect(panel?.match(/>Key</g)).toHaveLength(1);
  expect(diagram).toContain("widget ||--o{ report : &quot;Checks&quot;");
  expect(diagram).toContain("widget o|..o{ report : &quot;Reviews&quot;");
  expect(diagram).toContain("widget o|..o{ note : &quot;Checks&quot;");
  expect(diagram).toContain("folder o|..o{ widget : &quot;Contained in&quot;");
  expect(diagram).not.toContain("widget o|..o{ folder");
});
