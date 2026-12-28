import { expect, test } from "bun:test";
import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { catalogTypeHref, type CatalogEntry } from "../plugins/page/catalog/src/model.ts";
import { parseRelations } from "../plugins/page/catalog/src/presentation.ts";
import { CatalogTypePage } from "../plugins/page/catalog/src/type-page.tsx";

type StubProps = Readonly<Record<string, unknown>>;
type StubComponent = ComponentType<StubProps>;
type NavPages = NonNullable<UiComponentContext["pages"]>;

const catalogPages: NavPages = [
  {
    id: "catalog",
    label: "Каталог",
    href: "#catalog",
    page: {
      id: "catalog",
      nodes: [
        {
          id: "cat",
          componentId: "page.catalog",
          props: {
            catalog: {
              areas: [
                { id: "code", sections: { main: ["repository.list", "file.list", "directory.list"] } },
                { id: "deploy", sections: { main: ["environment.list"] } },
              ],
            },
          },
        },
      ],
    },
  } as unknown as NavPages[number],
];

function makeEntry(
  prefix: string,
  label: string,
  enabled = true,
  relations: CatalogEntry["relations"] = [],
): CatalogEntry {
  return {
    pluginId: `system.entity.${prefix}`,
    enabled,
    listOp: `${prefix}.list`,
    prefix,
    label,
    areaId: "code",
    areaLabel: "Код",
    areaOrder: 1,
    openLabel: "Открыть",
    section: "Код",
    about: "",
    fields: [],
    relations,
    schemaDiagram: "",
  };
}

const asText = (value: unknown): string => (typeof value === "string" ? value : "");

function makeContext(pages: UiComponentContext["pages"]): UiComponentContext {
  const registry: Record<string, StubComponent> = {
    "ui.page-header": (p) => createElement("h2", {}, asText(p.title)),
    "ui.record-header": (p) => createElement("h1", {}, asText(p.title)),
    "ui.badge": (p) => createElement("span", { "data-badge": "" }, p.children as ReactNode),
    "ui.card": (p) => createElement("div", { "data-card": "" }, p.content as ReactNode),
    "ui.collection-view": () => createElement("div"),
    "ui.action-binding": (p) => createElement("a", { href: p.href }, asText(p.label)),
    "ui.button": (p) =>
      typeof p.href === "string"
        ? createElement("a", { href: p.href, "data-testid": p["data-testid"] }, p.children as ReactNode)
        : createElement("button", { type: "button", "data-testid": p["data-testid"] }, p.children as ReactNode),
  };
  return {
    component: (name: string) => registry[name] ?? (() => null),
    hasReactComponent: (name: string) => Object.hasOwn(registry, name),
    operations: [],
    pages,
    route: [],
    theme: "dark",
    invoke: () => Promise.resolve({}),
    renderBlock: () => document.createElement("div"),
  } as unknown as UiComponentContext;
}

test("catalogTypeHref builds stable type links for enabled entries only", () => {
  expect(catalogTypeHref(catalogPages, makeEntry("file", "Файлы", true))).toBe("#catalog?area=code&type=file.list");
  expect(catalogTypeHref(catalogPages, makeEntry("environment", "Окружения", true))).toBe(
    "#catalog?area=deploy&type=environment.list",
  );
  expect(catalogTypeHref(catalogPages, makeEntry("file", "Файлы", false))).toBeUndefined();
  expect(catalogTypeHref(undefined, makeEntry("file", "Файлы", true))).toBeUndefined();
});

test("parseRelations preserves target prefixes alongside localized labels", () => {
  const rels = parseRelations(
    {
      relations: {
        out: ["repo.contains-file"],
        endpoints: { "repo.contains-file": [["code.repository"], ["code.file"]] },
      },
    },
    new Map(),
    undefined,
    "repository",
    "repository",
    {
      labels: new Map([
        ["repository", "Репозитории"],
        ["file", "Файлы"],
      ]),
      outByRel: new Map(),
      inByRel: new Map(),
    },
  );
  expect(rels[0]?.targetTypes).toEqual(["Файлы"]);
  expect(rels[0]?.targets).toEqual([{ prefix: "file", label: "Файлы" }]);
});

const repoWithRelations = () =>
  makeEntry("repository", "Репозитории", true, [
    {
      id: "owner",
      label: "Owner",
      direction: "forward",
      role: "required",
      targetTypes: ["Каталоги"],
      targets: [{ prefix: "directory", label: "Каталоги" }],
    },
    {
      id: "contains",
      label: "Contains",
      direction: "forward",
      targetTypes: ["Файлы", "Недоступный тип"],
      targets: [
        { prefix: "file", label: "Файлы" },
        { prefix: "ghost", label: "Недоступный тип" },
      ],
    },
    {
      id: "deployed-in",
      label: "Deployed in",
      direction: "inverse",
      targetTypes: ["Окружения", "Отключённый"],
      targets: [
        { prefix: "environment", label: "Окружения" },
        { prefix: "disabled", label: "Отключённый" },
      ],
    },
  ]);

test("CatalogTypePage renders links across all three relation columns and omits links for unavailable targets", () => {
  const repo = repoWithRelations();
  const allEntries = [
    repo,
    makeEntry("directory", "Каталоги"),
    makeEntry("file", "Файлы"),
    makeEntry("environment", "Окружения"),
    makeEntry("disabled", "Отключённый", false),
  ];
  const html = renderToStaticMarkup(
    createElement(CatalogTypePage, { context: makeContext(catalogPages), entry: repo, allEntries }),
  );
  expect(html).toContain('<a href="#catalog?area=code&amp;type=directory.list">Каталоги</a>');
  expect(html).toContain('<a href="#catalog?area=code&amp;type=file.list">Файлы</a>');
  expect(html).toContain('<a href="#catalog?area=deploy&amp;type=environment.list">Окружения</a>');
  expect(html).toContain('<span class="min-w-0 truncate text-ink">Недоступный тип</span>');
  expect(html).toContain('<span class="min-w-0 truncate text-ink">Отключённый</span>');
});
