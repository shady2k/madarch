import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { UiComponentContext, UiInlineContentProps, UiTypeAuthoringGuideProps } from "../packages/contracts/ui/src/index.ts";
import TypeAuthoringGuide from "../plugins/ui/type-authoring-guide/src/browser.tsx";
import { CatalogTypePage } from "../plugins/page/catalog/src/type-page.tsx";
import type { CatalogEntry } from "../plugins/page/catalog/src/model.ts";

const sampleGuide: UiTypeAuthoringGuideProps = {
  fillTips: [
    { id: "statement", label: "Формулировка", description: "Укажите условие и наблюдаемый результат или измеримый порог." },
    { id: "type", label: "Тип", description: "Классифицируйте обязательство, а не способ его проверки." },
  ],
  avoid: [
    "Не используйте расплывчатые цели вроде «должно быть удобно».",
    "Не подменяйте обязательство шагами теста.",
  ],
  example:
    "docToolchain, EARS-6: если `createTask` или `copyTask` перезапишет существующий файл проекта, `dtcw` должен прервать операцию, не изменив файл.",
  sources: [
    {
      id: "iso-29148",
      title: "ISO/IEC/IEEE 29148:2018",
      href: "https://www.iso.org/standard/72089.html",
      description: "Systems and software engineering — Life cycle processes — Requirements engineering",
      note: "Адаптировано из источника",
    },
  ],
};

function stubContext(): UiComponentContext {
  const inlineCalls: string[] = [];
  const map: Record<string, (props: Record<string, unknown>) => ReturnType<typeof createElement>> = {
    "ui.page-header": (p) => createElement("header", null, String(p.title ?? "")),
    "ui.badge": (p) => createElement("span", null, p.children as never),
    "ui.collection-view": () => createElement("div", { "data-testid": "stub-fields" }),
    "ui.button": (p) => createElement("button", null, p.children as never),
    "ui.schema-view": () => createElement("div", { "data-testid": "stub-schema" }),
    "ui.inline-content": (p) => {
      const { source } = p as unknown as UiInlineContentProps;
      inlineCalls.push(String(source));
      return createElement("span", { "data-testid": "stub-inline-content" }, String(source));
    },
  };
  const ctx = {
    operations: [],
    pages: [],
    signal: new AbortController().signal,
    invoke: () => Promise.resolve(null),
    hasReactComponent: (id: string) => id in map,
    component: (id: string) =>
      (map[id] ?? ((p: Record<string, unknown>) => createElement("div", null, p.children as never))) as never,
    inlineCalls,
  } as unknown as UiComponentContext;
  map["ui.type-authoring-guide"] = (p) =>
    createElement(TypeAuthoringGuide, {
      context: ctx,
      props: p as UiTypeAuthoringGuideProps,
    });
  return ctx;
}

test("TypeAuthoringGuide renders all four sections via ui.inline-content with responsive stack", () => {
  const ctx = stubContext();
  const html = renderToStaticMarkup(
    createElement(TypeAuthoringGuide, {
      context: ctx,
      props: {
        ...sampleGuide,
        fillTitle: "Как заполнить",
        avoidTitle: "Чего избегать",
        exampleTitle: "Пример",
        sourcesTitle: "Источники типа",
      },
    }),
  );
  expect(html).toContain('data-testid="type-authoring-guide"');
  expect(html).toContain("Как заполнить");
  expect(html).toContain("Формулировка");
  expect(html).toContain("Чего избегать");
  expect(html).toContain("Пример");
  expect(html).toContain('data-testid="stub-inline-content"');
  expect(html).toContain("Источники типа");
  expect(html).toContain('href="https://www.iso.org/standard/72089.html"');
  expect(html).toContain("ISO/IEC/IEEE 29148:2018 ↗");
  expect(html).toContain("Адаптировано из источника");
  expect(html).toContain("gap-[20px]");
  expect(html).toContain("min-[700px]:gap-[24px]");
  expect(html).toContain("gap-[4px]");
  expect(html).toContain("grid-cols-[minmax(0,1fr)]");
  expect(html).toContain("min-[700px]:grid-cols-[max-content_minmax(0,1fr)]");
});

test("TypeAuthoringGuide returns empty markup when all sections are empty and rejects unsafe href", () => {
  const ctx = stubContext();
  const empty = renderToStaticMarkup(
    createElement(TypeAuthoringGuide, {
      context: ctx,
      props: {},
    }),
  );
  expect(empty).toBe("");

  const unsafe = renderToStaticMarkup(
    createElement(TypeAuthoringGuide, {
      context: ctx,
      props: {
        sources: [{ title: "Bad link", href: "javascript:alert(1)" }],
      },
    }),
  );
  expect(unsafe).toContain("Bad link");
  expect(unsafe).not.toContain("javascript:");
  expect(unsafe).not.toContain("<a ");
});

test("CatalogTypePage renders sections in order: schema -> relations -> fields -> fill -> avoid -> example -> sources", () => {
  const entry: CatalogEntry = {
    pluginId: "system.entity.requirement",
    enabled: true,
    listOp: "requirement.list",
    prefix: "requirement",
    label: "Требования",
    areaId: "entities",
    areaLabel: "Сущности",
    areaOrder: 1,
    openLabel: "Открыть записи",
    section: "Сущности",
    about: "Что должна обеспечивать система",
    fields: [{ name: "statement", label: "Формулировка", kind: "Текст" }],
    relations: [],
    schemaDiagram: "erDiagram\n  requirement",
    authoringGuide: {
      hints: { statement: "Укажите условие и наблюдаемый результат." },
      avoid: ["Не используйте расплывчатые цели."],
      example: "Если `createTask` перезапишет файл, `dtcw` должен прервать операцию.",
    },
    catalogSources: [
      {
        id: "iso.29148.2018",
        document: "ISO/IEC/IEEE 29148:2018",
        details: "Systems and software engineering",
        href: "https://www.iso.org/standard/72089.html",
        kind: "adapted",
        internal: false,
      },
    ],
  };
  const html = renderToStaticMarkup(createElement(CatalogTypePage, { context: stubContext(), entry }));
  const idx = (needle: string) => {
    const pos = html.indexOf(needle);
    expect(pos).toBeGreaterThan(-1);
    return pos;
  };
  const positions = [
    idx('data-testid="stub-schema"'),
    idx("Relations"),
    idx('data-testid="stub-fields"'),
    idx('data-testid="type-authoring-fill"'),
    idx('data-testid="type-authoring-avoid"'),
    idx('data-testid="type-authoring-example"'),
    idx('data-testid="catalog-type-sources"'),
  ];
  for (let i = 1; i < positions.length; i += 1) {
    expect(positions[i]!).toBeGreaterThan(positions[i - 1]!);
  }
});
