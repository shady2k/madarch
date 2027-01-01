import { catalogRelation as rel } from "../test-support/catalog-relation.ts";
import { expect, test } from "bun:test";
import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { catalogTypeHref, type CatalogEntry } from "../plugins/page/catalog/src/model.ts";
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

const repoWithRelations = () =>
  makeEntry("repository", "Репозитории", true, [
    rel("repository", "owner", "forward", "directory", "Owner", "Каталоги", { required: true }),
    rel("repository", "contains", "forward", "file", "Contains", "Файлы"),
    rel("repository", "contains", "forward", "ghost", "Contains", "Недоступный тип"),
    rel("repository", "deployed-in", "inverse", "environment", "Deployed in", "Окружения"),
    rel("repository", "deployed-in", "inverse", "disabled", "Deployed in", "Отключённый"),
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
  expect(html).toContain('<a href="#catalog?area=code&amp;type=directory.list">Owner · Каталоги</a>');
  expect(html).toContain('<a href="#catalog?area=code&amp;type=file.list">Contains · Файлы</a>');
  expect(html).toContain('<a href="#catalog?area=deploy&amp;type=environment.list">Deployed in · Окружения</a>');
  expect(html).toContain('<span class="min-w-0 break-words text-ink">Contains · Недоступный тип</span>');
  expect(html).toContain('<span class="min-w-0 break-words text-ink">Deployed in · Отключённый</span>');
});
