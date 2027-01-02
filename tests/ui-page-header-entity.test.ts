import { expect, test } from "bun:test";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  UiBadgeProps,
  UiButtonProps,
  UiComponentContext,
  UiCopyKeyProps,
  UiObjectBinding,
  UiObjectModel,
  UiPageHeaderProps,
} from "../packages/contracts/ui/src/index.ts";
import { TitleRegion } from "../plugins/page/object/src/regions.tsx";
import BreadcrumbPlugin from "../plugins/ui/breadcrumb/src/browser.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";
import { fixtureComponent, fixtureProps, fixtureUiContext } from "../test-support/ui-fixture-component.ts";

const str = (value: string | undefined): string => value ?? "";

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
  const html = renderToStaticMarkup(createElement(PageHeaderPlugin, { context: fixtureUiContext({}), props }));
  const metadataStart = html.indexOf("page-header-metadata");
  expect(html).toContain("page-header-entity");
  expect(html).toContain('data-slot="crumbs"');
  expect(html).toContain('data-slot="key"');
  expect(html).toContain('data-slot="actions"');
  expect(html).toContain('data-slot="meta"');
  expect(metadataStart).toBeGreaterThan(html.indexOf("</h1>"));
  expect(metadataStart).toBeLessThan(html.indexOf('data-slot="lead"'));
});

const catalogPages: NonNullable<UiComponentContext["pages"]> = [
        {
          pageId: "catalog",
          href: "#catalog",
          page: { id: "catalog", nodes: [{ instanceId: "catalog", componentId: "page.catalog" }] },
        },
      ];

function objectContext(): UiComponentContext {
  return fixtureUiContext(
    {
      "ui.page-header": fixtureComponent(PageHeaderPlugin),
      "ui.breadcrumb": fixtureComponent(BreadcrumbPlugin),
      "ui.badge": fixtureProps<UiBadgeProps>((props) =>
        createElement("span", { "data-badge": String(props.variant) }, props.children),
      ),
      "ui.button": fixtureProps<UiButtonProps>((props) =>
        createElement(
          "button",
          {
            "data-testid": String(props["data-testid"]),
            "data-copy": String(props.copyValue),
          },
          props.children,
        ),
      ),
      "ui.metadata-line": fixtureProps<{ children?: ReactNode }>((props) =>
        createElement("div", { className: "ui-metadata-line" }, props.children),
      ),
      "ui.copy-key": fixtureProps<UiCopyKeyProps>((props) => {
        const value = str(props.value);
        const button = createElement("button", {
          "data-testid": str(props.testId) || `copy-key-${value}`,
          "data-copy": str(props.full) || value,
        });
        return props.iconOnly ? button : createElement("span", { "data-copy-key": value }, value, button);
      }),
    },
    {
      instanceId: "obj-1",
      componentId: "page.object",
      pages: catalogPages,
    },
    () => null,
  );
}

function objectFixtures(): { model: UiObjectModel; binding: UiObjectBinding } {
  const model: UiObjectModel = {
    owner: "adr",
    revision: 1,
    relations: [],
    schema: {
      entityType: "adr",
      kind: "doc.adr",
      bodyFields: [],
      acceptsBlocks: false,
      keyFields: ["identifier"],
      titleField: "title",
      fieldRules: { identifier: { type: "text" }, title: { type: "text" } },
    },
    properties: { identifier: "ADR-0008", status: "active", title: "CLI authentication" },
    title: "CLI authentication",
    body: [],
    ref: { entityKind: "doc.adr", id: "a1" },
  };
  const binding: UiObjectBinding = {
    entityKind: "doc.adr",
    listOperation: "adr.list",
    detail: { operation: "adr.get", inputField: "id", idField: "id" },
    canUpdate: false,
    owner: "adr",
    collection: {
      space: "Entities",
      columns: ["title"],
      label: "Архитектурные решения",
      locales: {
        en: { title: "Architecture Decision Record", "field-identifier": "Identifier", "value-active": "Active" },
      },
    },
  };
  return { model, binding };
}

test("page/object TitleRegion delegates heading, key and metadata to ui.page-header slots", () => {
  const { model, binding } = objectFixtures();
  const html = renderToStaticMarkup(createElement(TitleRegion, { context: objectContext(), model, binding }));
  const metadataStart = html.indexOf("page-header-metadata");
  expect(html).toContain('data-region="title"');
  expect(html).toContain("page-header-entity");
  expect(html).toContain("CLI authentication");
  expect(html).toContain("ADR-0008");
  expect(html).toContain('data-testid="copy-key-ADR-0008"');
  expect(html).toContain("ui-metadata-line");
  expect(html.indexOf('href="#catalog?type=adr.list"')).toBeLessThan(html.indexOf("<h1"));
  expect(metadataStart).toBeGreaterThan(html.indexOf("</h1>"));
  expect(html.indexOf('data-badge="outline"')).toBeGreaterThan(metadataStart);
  expect(html).toContain(">Active<");
});

test("read-only object keeps the type link without a status or key", () => {
  const { model, binding } = objectFixtures();
  const html = renderToStaticMarkup(
    createElement(TitleRegion, { context: objectContext(), model: { ...model, properties: {} }, binding }),
  );
  expect(html).toMatch(/<a[^>]+href="#catalog\?type=adr\.list"[^>]*>Architecture Decision Record<\/a>/);
  expect(html).not.toContain("copy-key-ADR-0008");
  expect(html).not.toContain('data-badge="outline"');
});

test("ui.page-header wraps titleControlBefore above heading on narrow screens", () => {
  const props: UiPageHeaderProps = {
    variant: "entity",
    title: "Создание сценария использования",
    titleControlBefore: true,
    titleControl: createElement("span", { "data-slot": "key" }, "UC-006"),
  };
  const html = renderToStaticMarkup(createElement(PageHeaderPlugin, { context: fixtureUiContext({}), props }));
  expect(html).toContain("flex-wrap");
  expect(html).toContain("min-[640px]:flex-nowrap");
  expect(html).toContain("max-[639px]:basis-full");
  expect(html).toContain("min-[640px]:flex-1");
  expect(html.indexOf('data-slot="key"')).toBeLessThan(html.indexOf("<h1"));
});
