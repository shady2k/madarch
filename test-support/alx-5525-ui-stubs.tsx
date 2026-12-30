import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";

export type Stub = (props: Record<string, unknown>) => ReactElement;
export const str = (value: unknown): string => (typeof value === "string" ? value : "");

export const STUBS: Record<string, Stub> = {
  "ui.page-header": (p) =>
    p.variant === "section"
      ? createElement("h2", { "data-section": str(p.title) })
      : createElement(
          "header",
          { "data-page-header": str(p.title), "data-title-style": str(p.titleStyle) },
          p.breadcrumbs as ReactNode,
          p.badge as ReactNode,
          p.actions as ReactNode,
        ),
  "ui.record-header": (p) =>
    createElement(
      "header",
      { "data-record-header": str(p.title), "data-record-style": str(p.titleStyle) },
      p.badge as ReactNode,
      p.actions as ReactNode,
    ),
  "ui.tabs": (p) =>
    createElement("nav", {
      "data-tabs": str(p.label),
      "data-active": str(p.activeId),
      "data-items": JSON.stringify(p.items ?? []),
    }),
  "ui.button": (p) =>
    p.href
      ? createElement("a", { href: str(p.href), "data-button": "link" }, p.children as ReactNode)
      : createElement("button", { "data-button": "action" }, p.children as ReactNode),
  "ui.badge": (p) => createElement("span", { "data-badge": "1" }, p.children as ReactNode),
  "ui.breadcrumb": (p) => createElement("nav", { "data-breadcrumb": JSON.stringify(p.items ?? []) }),
  "ui.inline-content": (p) => createElement("span", { "data-inline": str(p.source) }),
  "ui.typography": (p) => createElement("p", { "data-typography": "1" }, p.children as ReactNode),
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
      p.fields as ReactNode,
      p.relations as ReactNode,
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
      p.actions as ReactNode,
      p.fields as ReactNode,
      p.relations as ReactNode,
    ),
  "ui.entity-page": (p) =>
    createElement(
      "article",
      {
        "data-entity-page": "1",
        "data-has-properties": String(p.properties !== undefined),
        "data-has-relations": String(p.relations !== undefined),
      },
      p.header as ReactNode,
      p.properties as ReactNode,
      p.document as ReactNode,
      p.relations as ReactNode,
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
      p.badge as ReactNode,
      p.lead as ReactNode,
      p.records as ReactNode,
    ),
  "ui.record-summary": (p) => createElement("div", { "data-record-summary": "1" }, p.children as ReactNode),
  "ui.action-binding": (p) => createElement("a", { "data-action-binding": str(p.href) }, p.label as ReactNode),
  "ui.collection-view": (p) => createElement("div", { "data-collection-view": str(p.presentation) }),
  "ui.field-heading": (p) => createElement("span", { "data-field-heading": str(p.label) }),
  "ui.collection-message": (p) => createElement("p", { "data-collection-message": str(p.kind) }, p.text as ReactNode),
  "ui.alert": (p) => createElement("div", { "data-alert": str(p.variant) }, p.children as ReactNode),
};

export function makeContext(omit: readonly string[] = []): UiComponentContext {
  const present = new Set(Object.keys(STUBS).filter((id) => !omit.includes(id)));
  return {
    instanceId: "wave3",
    componentId: "test",
    operations: [],
    pages: [],
    invoke: () => Promise.resolve({}),
    signal: new AbortController().signal,
    hasReactComponent: (id: string) => present.has(id),
    component: (id: string) => {
      const component = STUBS[id];
      if (!component || omit.includes(id)) throw new Error(`missing stub ${id}`);
      return component;
    },
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
  } as unknown as UiComponentContext;
}

export function renderWith(
  Component: (props: never) => ReactNode,
  props: unknown,
  omit: readonly string[] = [],
): string {
  const context = makeContext(omit);
  return renderToStaticMarkup(createElement(Component as never, { context, props } as never));
}
