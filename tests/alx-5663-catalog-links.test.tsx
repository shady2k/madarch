import { catalogRelation as rel } from "../test-support/catalog-relation.ts";
import { expect, test } from "bun:test";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReadingLayout from "../plugins/ui/reading-layout/src/browser.tsx";
import RelationRail from "../plugins/ui/relation-rail/src/browser.tsx";
import { fixtureComponent, fixtureProps, fixtureUiContext } from "../test-support/ui-fixture-component.ts";
import type {
  UiActionBindingProps,
  UiBadgeProps,
  UiButtonProps,
  UiComponentContext,
  UiPageHeaderProps,
  UiRecordHeaderProps,
} from "../packages/contracts/ui/src/index.ts";
import { catalogTypeHref, type CatalogEntry } from "../plugins/page/catalog/src/model.ts";
import { CatalogTypePage } from "../plugins/page/catalog/src/type-page.tsx";

type NavPages = NonNullable<UiComponentContext["pages"]>;

const catalogPages: NavPages = [
  {
    pageId: "catalog",
    href: "#catalog",
    page: {
      id: "catalog",
      nodes: [
        {
          instanceId: "cat",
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
  },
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

function makeContext(pages: NavPages): UiComponentContext {
  return fixtureUiContext(
    {
      "ui.page-header": fixtureProps<UiPageHeaderProps>((p) => createElement("h2", {}, p.title)),
      "ui.reading-layout": fixtureComponent(ReadingLayout),
      "ui.relation-rail": fixtureComponent(RelationRail),
      "ui.record-header": fixtureProps<UiRecordHeaderProps>((p) => createElement("h1", {}, p.title)),
      "ui.badge": fixtureProps<UiBadgeProps>((p) => createElement("span", { "data-badge": "" }, p.children)),
      "ui.card": fixtureProps<{ content?: ReactNode }>((p) => createElement("div", { "data-card": "" }, p.content)),
      "ui.collection-view": () => createElement("div"),
      "ui.action-binding": fixtureProps<UiActionBindingProps>((p) => createElement("a", { href: p.href }, p.label)),
      "ui.button": fixtureProps<UiButtonProps>((p) =>
        typeof p.href === "string"
          ? createElement("a", { href: p.href, "data-testid": p["data-testid"] }, p.children)
          : createElement("button", { type: "button", "data-testid": p["data-testid"] }, p.children),
      ),
    },
    { pages },
    () => null,
  );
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
  expect(html).toContain('href="#catalog?area=code&amp;type=directory.list"');
  expect(html).toContain("Owner → ");
  expect(html).toContain(">Каталоги</a>");
  expect(html).toContain('href="#catalog?area=code&amp;type=file.list"');
  expect(html).toContain("Contains → ");
  expect(html).toContain(">Файлы</a>");
  expect(html).toContain('href="#catalog?area=deploy&amp;type=environment.list"');
  expect(html).toContain(">Окружения</a>");
  expect(html).toContain(" → Deployed in");
  expect(html).toContain(">Недоступный тип</span>");
  expect(html).toContain(">Отключённый</span>");
  expect(html).not.toContain("type=disabled.list");
  expect(html).not.toContain("type=ghost.list");
});
