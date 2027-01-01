import { fixtureComponent, fixtureProps, fixtureUiContext } from "../test-support/ui-fixture-component.ts";
import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  UiComponentContext,
  UiReadingLayoutProps,
  UiRelationRailProps,
  UiPageHeaderProps,
  UiRecordHeaderProps,
  UiTypographyProps,
  UiDefinitionListProps,
  UiBadgeProps,
  UiButtonProps,
  UiIconProps,
  UiFieldHeadingProps,
  UiCollectionViewProps,
  UiTabsProps,
  UiInlineContentProps,
  UiTypeAuthoringGuideProps,
} from "../packages/contracts/ui/src/index.ts";
import ReadingLayoutPlugin from "../plugins/ui/reading-layout/src/browser.tsx";
import RelationRailPlugin from "../plugins/ui/relation-rail/src/browser.tsx";
import TypeAuthoringGuidePlugin from "../plugins/ui/type-authoring-guide/src/browser.tsx";
import { FieldsView } from "../plugins/ui/collection-view/src/fields.tsx";
import { CatalogTypePage } from "../plugins/page/catalog/src/type-page.tsx";
import type { CatalogEntry } from "../plugins/page/catalog/src/model.ts";

const components = {
  "ui.page-header": fixtureProps<UiPageHeaderProps>((p) => createElement("header", null, p.title)),
  "ui.record-header": fixtureProps<UiRecordHeaderProps>((p) => createElement("h1", null, p.title)),
  "ui.typography": fixtureProps<UiTypographyProps>((p) => createElement("p", null, p.children)),
  "ui.definition-list": fixtureProps<UiDefinitionListProps>((p) =>
    createElement(
      "dl",
      { "data-variant": p.variant ?? "default" },
      p.items.map((item) => createElement("div", { key: item.id }, item.label, ":", item.value)),
    ),
  ),
  "ui.badge": fixtureProps<UiBadgeProps>((p) => createElement("span", { "data-badge": "1" }, p.children)),
  "ui.button": fixtureProps<UiButtonProps>((p) =>
    createElement(
      "button",
      {
        type: p.type,
        "aria-expanded": p["aria-expanded"],
        "aria-label": p["aria-label"],
        "data-testid": p["data-testid"],
      },
      p.children,
    ),
  ),
  "ui.icon": fixtureProps<UiIconProps>((p) => createElement("span", { "data-icon": p.name })),
  "ui.field-heading": fixtureProps<UiFieldHeadingProps>((p) => createElement("strong", null, p.label)),
  "ui.schema-view": () => createElement("div", { "data-testid": "stub-schema" }, "schema"),
  "ui.inline-content": fixtureProps<UiInlineContentProps>((p) =>
    createElement("span", { "data-testid": "stub-inline-content" }, String(p.source)),
  ),
  "ui.reading-layout": fixtureComponent<UiReadingLayoutProps>((args) => createElement(ReadingLayoutPlugin, args)),
  "ui.relation-rail": fixtureComponent<UiRelationRailProps>((args) => createElement(RelationRailPlugin, args)),
  "ui.type-authoring-guide": fixtureComponent<UiTypeAuthoringGuideProps>((args) =>
    createElement(TypeAuthoringGuidePlugin, args),
  ),
  "ui.collection-view": fixtureComponent<UiCollectionViewProps>(({ context, props }) =>
    props ? createElement(FieldsView, { context, raw: props }) : null,
  ),
};

function makeContext(extra: Readonly<Record<string, ReturnType<typeof fixtureComponent>>> = {}): UiComponentContext {
  const context = fixtureUiContext({ ...components, ...extra }, { pages: [], invoke: () => Promise.resolve(null) });
  return {
    ...context,
    component: (id) =>
      context.hasReactComponent?.(id)
        ? context.component(id)
        : (props) => createElement("div", null, (props as Pick<UiTypographyProps, "children">).children),
  };
}

test("TypeAuthoringGuide r5 renders avoid -> example -> schema -> sources with no how-to-fill list", () => {
  const ctx = makeContext();
  const html = renderToStaticMarkup(
    createElement(TypeAuthoringGuidePlugin, {
      context: ctx,
      props: {
        avoid: ["Не используйте расплывчатые цели."],
        example: "Если `createTask` перезапишет файл, `dtcw` должен прервать операцию.",
        schema: createElement("div", { "data-testid": "stub-schema" }, "ER"),
        sources: [
          {
            id: "iso",
            title: "ISO/IEC/IEEE 29148:2018",
            href: "https://www.iso.org/standard/72089.html",
            description: "Requirements engineering",
            note: "Адаптировано из источника",
          },
        ],
      } satisfies UiTypeAuthoringGuideProps,
    }),
  );
  expect(html).not.toContain("Как заполнить");
  expect(html).toContain('data-testid="stub-inline-content"');
  expect(html).toContain("ISO/IEC/IEEE 29148:2018 ↗");
  const avoidPos = html.indexOf('data-testid="type-authoring-avoid"');
  const exPos = html.indexOf('data-testid="type-authoring-example"');
  const schemaPos = html.indexOf('data-testid="type-authoring-schema"');
  const srcPos = html.indexOf('data-testid="type-authoring-sources"');
  expect(avoidPos).toBeGreaterThan(-1);
  expect(exPos).toBeGreaterThan(avoidPos);
  expect(schemaPos).toBeGreaterThan(exPos);
  expect(srcPos).toBeGreaterThan(schemaPos);
});

test("TypeAuthoringGuide rejects unsafe href and returns empty when empty", () => {
  const ctx = makeContext();
  expect(renderToStaticMarkup(createElement(TypeAuthoringGuidePlugin, { context: ctx, props: {} }))).toBe("");
  const unsafe = renderToStaticMarkup(
    createElement(TypeAuthoringGuidePlugin, {
      context: ctx,
      props: { sources: [{ title: "Bad", href: "javascript:alert(1)" }] },
    }),
  );
  expect(unsafe).toContain("Bad");
  expect(unsafe).not.toContain("javascript:");
  expect(unsafe).not.toContain("<a ");
});

test("CatalogTypePage uses ReadingLayout, collapsible RelationRail, inline field hints, and exact order", () => {
  const ctx = makeContext();
  const entry: CatalogEntry = {
    pluginId: "system.entity.requirement",
    enabled: true,
    listOp: "requirement.list",
    prefix: "requirement",
    label: "Требования",
    areaId: "entities",
    areaLabel: "Требования",
    areaOrder: 1,
    openLabel: "Открыть записи",
    section: "Требования",
    about: "Что должна обеспечивать система",
    fields: [
      {
        name: "statement",
        label: "Формулировка",
        kind: "Текст",
        rules: ["Обязательное"],
        purpose: "Проверяемая формулировка.",
      },
      { name: "priority", label: "Приоритет", kind: "Список", purpose: "Приоритет реализации." },
    ],
    relations: [
      {
        id: "partOf",
        from: "requirement",
        to: "feature",
        label: "Является частью",
        direction: "forward",
        target: { prefix: "feature", label: "Фича" },
        required: false,
        managed: false,
        keyOnly: false,
      },
      {
        id: "implements",
        from: "task",
        to: "requirement",
        label: "Реализует",
        direction: "inverse",
        target: { prefix: "task", label: "Задача" },
        required: false,
        managed: true,
        keyOnly: false,
      },
    ],
    schemaDiagram: "erDiagram\n  requirement",
    authoringGuide: {
      hints: {
        statement: "Укажите условие и наблюдаемый результат.",
        priority: "Приоритет реализации.", // identical to purpose -> deduplicated
      },
      avoid: ["Не используйте расплывчатые цели."],
      example: "Если `createTask` перезапишет файл, `dtcw` должен прервать операцию.",
    },
    catalogSources: [
      {
        id: "iso.29148.2018",
        document: "ISO/IEC/IEEE 29148:2018",
        details: "Requirements engineering",
        href: "https://www.iso.org/standard/72089.html",
        kind: "adapted",
        internal: false,
      },
    ],
  };
  const html = renderToStaticMarkup(createElement(CatalogTypePage, { context: ctx, entry }));
  expect(html).toContain('data-testid="reading-layout"');
  expect(html).toContain('data-testid="catalog-relation-rail"');
  expect(html).toContain('data-testid="catalog-relation-rail-toggle"');
  expect(html).toContain('data-variant="compact"');
  // Unique hint is shown inline; duplicate hint (same as purpose) appears only once
  expect(html).toContain("Укажите условие и наблюдаемый результат.");
  expect(html.split("Приоритет реализации.").length - 1).toBe(1);
  // Predicate direction for forward vs inverse
  expect(html).toContain("Является частью → ");
  expect(html).toContain(" → Реализует");
  // True DOM & keyboard focus order: fields -> relation rail -> avoid -> example -> schema -> sources
  const positions = [
    html.indexOf('data-testid="catalog-fields"'),
    html.indexOf('data-testid="catalog-relation-rail"'),
    html.indexOf('data-testid="type-authoring-avoid"'),
    html.indexOf('data-testid="type-authoring-example"'),
    html.indexOf('data-testid="type-authoring-schema"'),
    html.indexOf('data-testid="catalog-type-sources"'),
  ];
  for (let i = 0; i < positions.length; i += 1) {
    expect(positions[i]!).toBeGreaterThan(-1);
    if (i > 0) expect(positions[i]!).toBeGreaterThan(positions[i - 1]!);
  }
});

test("CatalogTypePage keeps active about tab when records route is absent and renders records tab when present", () => {
  const ctx = makeContext({
    "ui.tabs": fixtureProps<UiTabsProps>((p) =>
      createElement(
        "nav",
        { "data-testid": p.testId ?? "tabs", "data-active": p.activeId ?? "" },
        (p.items ?? []).map((item) =>
          item.href
            ? createElement("a", { key: item.id, href: item.href, "data-tab": item.id }, item.label)
            : createElement(
                "span",
                { key: item.id, "data-tab": item.id, "aria-current": item.active ? "page" : undefined },
                item.label,
              ),
        ),
      ),
    ),
  });

  const baseEntry: CatalogEntry = {
    pluginId: "system.entity.requirement",
    enabled: true,
    listOp: "requirement.list",
    prefix: "requirement",
    label: "Требования",
    areaId: "entities",
    areaLabel: "Требования",
    areaOrder: 1,
    openLabel: "Открыть записи",
    section: "Требования",
    about: "",
    schemaDiagram: "",
    fields: [],
    relations: [],
  };

  // Without recordsHref / pageId: only active "about" tab is shown (no broken "records" link)
  const withoutHref = renderToStaticMarkup(createElement(CatalogTypePage, { context: ctx, entry: baseEntry }));
  expect(withoutHref).toContain('data-testid="type-page-tabs"');
  expect(withoutHref).toContain('data-tab="about"');
  expect(withoutHref).not.toContain('data-tab="records"');

  // With queryHref: both "records" (clickable) and active "about" tabs are shown
  const withHref = renderToStaticMarkup(
    createElement(CatalogTypePage, { context: ctx, entry: { ...baseEntry, queryHref: "#records/requirement" } }),
  );
  expect(withHref).toContain('data-testid="type-page-tabs"');
  expect(withHref).toContain('data-tab="records"');
  expect(withHref).toContain('href="#records/requirement"');
  expect(withHref).toContain('data-tab="about"');
});
