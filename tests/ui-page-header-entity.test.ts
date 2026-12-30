import { expect, test } from "bun:test";
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  UiComponentContext,
  UiObjectBinding,
  UiObjectModel,
  UiPageHeaderProps,
} from "../packages/contracts/ui/src/index.ts";
import { TitleRegion } from "../plugins/page/object/src/regions.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";

const str = (value: unknown): string => (typeof value === "string" ? value : "");

test("ui.page-header entity variant renders the EntityHeading slots in order", () => {
  const props: UiPageHeaderProps = {
    variant: "entity",
    title: "Архитектурное решение",
    breadcrumbs: createElement("nav", { "data-slot": "crumbs" }, "Home / Records"),
    titleControl: createElement("span", { "data-slot": "key" }, "ADR-0008"),
    actions: createElement("button", { "data-slot": "actions" }, "Edit"),
    metadata: createElement("span", { "data-slot": "meta" }, "Accepted"),
    lead: createElement("p", { "data-slot": "lead" }, "Lead text"),
  };
  const html = renderToStaticMarkup(createElement(PageHeaderPlugin, { context: {} as never, props }));
  const metadataStart = html.indexOf("page-header-metadata");
  expect(html).toContain("page-header-entity");
  expect(html).toContain('data-slot="crumbs"');
  expect(html).toContain('data-slot="key"');
  expect(html).toContain('data-slot="actions"');
  expect(html).toContain('data-slot="meta"');
  expect(metadataStart).toBeGreaterThan(html.indexOf("</h1>"));
  expect(metadataStart).toBeLessThan(html.indexOf('data-slot="lead"'));
});

function objectContext(): UiComponentContext {
  const components: Record<string, (props: Record<string, unknown>) => ReactElement> = {
    "ui.page-header": (props) =>
      PageHeaderPlugin({ context: {} as never, props: props as unknown as UiPageHeaderProps }),
    "ui.breadcrumb": (props) =>
      createElement(
        "nav",
        { "data-slot": "breadcrumb" },
        ((props.items ?? []) as { readonly label: string }[]).map((item) => item.label).join(" / "),
      ),
    "ui.badge": (props) => createElement("span", { "data-badge": String(props.variant) }, props.children as ReactNode),
    "ui.button": (props) =>
      createElement(
        "button",
        { "data-testid": String(props["data-testid"]), "data-copy": String(props.copyValue) },
        props.children as ReactNode,
      ),
    "ui.metadata-line": (props) => createElement("div", { className: "ui-metadata-line" }, props.children as ReactNode),
    "ui.copy-key": (props) => {
      const value = str(props.value);
      const button = createElement("button", {
        "data-testid": str(props.testId) || `copy-key-${value}`,
        "data-copy": str(props.full) || value,
      });
      return props.iconOnly ? button : createElement("span", { "data-copy-key": value }, value, button);
    },
  };
  return {
    instanceId: "obj-1",
    componentId: "page.object",
    operations: [],
    signal: new AbortController().signal,
    hasReactComponent: (id: string) => Object.hasOwn(components, id),
    component: (id: string) => components[id] ?? (() => null),
    renderBlock: () => null,
    renderComponent: () => Promise.resolve(null),
    invoke: () => Promise.resolve({}),
  } as unknown as UiComponentContext;
}

function objectFixtures(): { model: UiObjectModel; binding: UiObjectBinding } {
  const model = {
    schema: {
      keyFields: ["identifier"],
      titleField: "title",
      fieldRules: { identifier: { type: "text" }, title: { type: "text" } },
    },
    properties: { identifier: "ADR-0008", status: "active", title: "Архитектурное решение" },
    title: "Архитектурное решение",
    body: [],
    ref: { entityKind: "doc.adr", id: "a1" },
  } as unknown as UiObjectModel;
  const binding = {
    owner: "adr",
    collection: {
      label: "Архитектурные решения",
      locales: { en: { "field-identifier": "Identifier", "value-active": "Active" } },
    },
  } as unknown as UiObjectBinding;
  return { model, binding };
}

test("page/object TitleRegion delegates heading, key and metadata to ui.page-header slots", () => {
  const { model, binding } = objectFixtures();
  const html = renderToStaticMarkup(createElement(TitleRegion, { context: objectContext(), model, binding }));
  const metadataStart = html.indexOf("page-header-metadata");
  expect(html).toContain('data-region="title"');
  expect(html).toContain("page-header-entity");
  expect(html).toContain("Архитектурное решение");
  expect(html).toContain("ADR-0008");
  expect(html).toContain('data-testid="copy-key-ADR-0008"');
  expect(html).toContain("ui-metadata-line");
  expect(html.indexOf('data-slot="breadcrumb"')).toBeLessThan(html.indexOf("<h1"));
  expect(metadataStart).toBeGreaterThan(html.indexOf("</h1>"));
  expect(html.indexOf('data-badge="outline"')).toBeGreaterThan(metadataStart);
  expect(html).toContain(">Active<");
});

test("ui.page-header wraps titleControlBefore above heading on narrow screens", () => {
  const props: UiPageHeaderProps = {
    variant: "entity",
    title: "Создание сценария использования",
    titleControlBefore: true,
    titleControl: createElement("span", { "data-slot": "key" }, "UC-006"),
  };
  const html = renderToStaticMarkup(createElement(PageHeaderPlugin, { context: {} as never, props }));
  expect(html).toContain("flex-wrap");
  expect(html).toContain("min-[640px]:flex-nowrap");
  expect(html).toContain("max-[639px]:basis-full");
  expect(html).toContain("min-[640px]:flex-1");
  expect(html.indexOf('data-slot="key"')).toBeLessThan(html.indexOf("<h1"));
});
