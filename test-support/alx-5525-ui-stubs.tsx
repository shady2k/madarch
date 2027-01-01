import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { fixtureProps, fixtureUiContext } from "./ui-fixture-component.ts";
import type { UiReactComponentProps, UiComponentContext } from "../packages/contracts/ui/src/index.ts";

type StubProps = Partial<
  Record<
    | "variant"
    | "title"
    | "titleStyle"
    | "label"
    | "activeId"
    | "href"
    | "source"
    | "format"
    | "fieldsTitle"
    | "relationsTitle"
    | "diagram"
    | "testId"
    | "about"
    | "schemaDiagram"
    | "activeTab"
    | "presentation"
    | "kind",
    string
  > &
    Record<
      | "breadcrumbs"
      | "badge"
      | "actions"
      | "children"
      | "fields"
      | "relations"
      | "header"
      | "main"
      | "aside"
      | "after"
      | "properties"
      | "document"
      | "lead"
      | "records"
      | "text",
      ReactNode
    > &
    Record<"items" | "trail" | "tabs", readonly object[]> & {
      asideDisclosure?: { renderHeader?: (trailing: ReactNode) => ReactNode };
    }
>;
type Stub = (props: StubProps) => ReactElement;
const str = (value: ReactNode): string => (typeof value === "string" ? value : "");

export const STUBS: Record<string, Stub> = {
  "ui.page-header": (p) =>
    p.variant === "section"
      ? createElement("h2", { "data-section": str(p.title) })
      : createElement(
          "header",
          { "data-page-header": str(p.title), "data-title-style": str(p.titleStyle) },
          p.breadcrumbs,
          p.badge,
          p.actions,
        ),
  "ui.record-header": (p) =>
    createElement(
      "header",
      { "data-record-header": str(p.title), "data-record-style": str(p.titleStyle) },
      p.badge,
      p.actions,
    ),
  "ui.tabs": (p) =>
    createElement("nav", {
      "data-tabs": str(p.label),
      "data-active": str(p.activeId),
      "data-items": JSON.stringify(p.items ?? []),
    }),
  "ui.button": (p) =>
    p.href
      ? createElement("a", { href: str(p.href), "data-button": "link" }, p.children)
      : createElement("button", { "data-button": "action" }, p.children),
  "ui.badge": (p) => createElement("span", { "data-badge": "1" }, p.children),
  "ui.type-authoring-guide": () => createElement("section", { "data-authoring-guide": "1" }),
  "ui.relation-rail": () => createElement("aside", { "data-relation-rail": "1" }),
  "ui.definition-list": () => createElement("dl"),
  "ui.reading-layout": (p) => createElement("section", { "data-reading-layout": "1" }, p.main, p.aside, p.after),
  "ui.breadcrumb": (p) => createElement("nav", { "data-breadcrumb": JSON.stringify(p.items ?? []) }),
  "ui.inline-content": (p) => createElement("span", { "data-inline": str(p.source) }),
  "ui.typography": (p) => createElement("p", { "data-typography": "1" }, p.children),
  "ui.diagram-frame": (p) =>
    createElement("div", {
      "data-diagram": str(p.source),
      "data-diagram-title": str(p.title),
      "data-format": str(p.format),
    }),
  "ui.schema-view": (p) =>
    createElement(
      "section",
      {
        "data-schema-view": str(p.fieldsTitle),
        "data-relations-title": str(p.relationsTitle),
        "data-diagram": str(p.diagram),
      },
      p.fields,
      p.relations,
    ),
  "ui.type-definition": (p) =>
    createElement(
      "section",
      {
        "data-testid": str(p.testId),
        "data-type-definition": str(p.title),
        "data-about": str(p.about),
        "data-diagram": str(p.schemaDiagram),
        "data-trail": JSON.stringify(p.trail ?? []),
      },
      p.actions,
      p.fields,
      p.relations,
    ),
  "ui.entity-page": (p) =>
    createElement(
      "article",
      {
        "data-entity-page": "1",
        "data-has-properties": String(p.properties !== undefined),
        "data-has-relations": String(p.relations !== undefined),
      },
      p.header ?? p.asideDisclosure?.renderHeader?.(null),
      p.properties,
      p.document,
      p.relations,
    ),
  "ui.entity-workspace": (p) =>
    createElement(
      "section",
      {
        "data-entity-workspace": str(p.title),
        "data-active-tab": str(p.activeTab),
        "data-trail": JSON.stringify(p.trail ?? []),
        "data-tabs": JSON.stringify(p.tabs ?? []),
      },
      p.badge,
      p.lead,
      p.records,
    ),
  "ui.record-summary": (p) => createElement("div", { "data-record-summary": "1" }, p.children),
  "ui.action-binding": (p) => createElement("a", { "data-action-binding": str(p.href) }, p.label),
  "ui.collection-view": (p) => createElement("div", { "data-collection-view": str(p.presentation) }),
  "ui.field-heading": (p) => createElement("span", { "data-field-heading": str(p.label) }),
  "ui.collection-message": (p) => createElement("p", { "data-collection-message": str(p.kind) }, p.text),
  "ui.alert": (p) => createElement("div", { "data-alert": str(p.variant) }, p.children),
};

export function makeContext(omit: readonly string[] = []): UiComponentContext {
  const present = Object.entries(STUBS).filter(([id]) => !omit.includes(id));
  return {
    ...fixtureUiContext(Object.fromEntries(present.map(([id, render]) => [id, fixtureProps(render)])), {
      instanceId: "wave3",
      pages: [],
    }),
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
  };
}

export function renderWith<P extends object>(
  Component: (args: UiReactComponentProps<P>) => ReactNode,
  props: P,
  omit: readonly string[] = [],
): string {
  return renderToStaticMarkup(createElement(Component, { context: makeContext(omit), props }));
}
