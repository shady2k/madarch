import "./dom.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { installLocalization, localization } from "../packages/contracts/i18n/src/index.ts";
import { STATUS_VARIANTS, TABLE_CONFIG } from "../apps/madarch/src/web-view-config.ts";
import { PRODUCT_MANAGEMENT_PRESET as PM } from "../plugins/preset/product-management/src/index.ts";
import { hashHref, type UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { __modules } from "../plugins/interface/web/src/platform-runtime.ts";
import { createComponentLookup, UiRuntimeContext } from "../plugins/interface/web/src/react-registry.tsx";
import { bootLocalization } from "../plugins/platform/i18n/src/browser.ts";
import Badge from "../plugins/ui/badge/src/browser.tsx";
import Breadcrumb from "../plugins/ui/breadcrumb/src/browser.tsx";
import Button from "../plugins/ui/button/src/browser.tsx";
import Card from "../plugins/ui/card/src/browser.tsx";
import ChoiceMenu from "../plugins/ui/choice-menu/src/browser.tsx";
import Definitions from "../plugins/ui/definition-list/src/browser.tsx";
import FilterBar from "../plugins/ui/filter-bar/src/browser.tsx";
import Icon from "../plugins/ui/icon/src/browser.tsx";
import Input from "../plugins/ui/input/src/browser.tsx";
import PageHeader from "../plugins/ui/page-header/src/browser.tsx";
import Sheet from "../plugins/ui/sheet/src/browser.tsx";
import Table from "../plugins/ui/table/src/browser.tsx";
import { headerLabel } from "../plugins/ui/table/src/table-config.ts";
import Tabs from "../plugins/ui/tabs/src/browser.tsx";
import CollectionView from "../plugins/view/collection/src/browser.tsx";
import ObjectPageView from "../plugins/view/object-page/src/browser.tsx";
import RelationsView from "../plugins/view/relations/src/browser.tsx";
import { entityDescriptors } from "../test-support/entity-descriptors.ts";
import { SharedReact } from "./ui-platform-widgets.ts";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const UI_MAP = [
  ["ui.badge", Badge],
  ["ui.breadcrumb", Breadcrumb],
  ["ui.button", Button],
  ["ui.card", Card],
  ["ui.choice-menu", ChoiceMenu],
  ["ui.definition-list", Definitions],
  ["ui.filter-bar", FilterBar],
  ["ui.icon", Icon],
  ["ui.input", Input],
  ["ui.page-header", PageHeader],
  ["ui.sheet", Sheet],
  ["ui.table", Table],
  ["ui.tabs", Tabs],
  ["view.relations", RelationsView],
] as const;
const REGISTRY = createComponentLookup(new Map(UI_MAP.map(([n, render]) => [n, { render, framework: "react" }])));
const OPS: UiComponentContext["operations"] = (
  [
    ["task", "Задачи", ["title", "status", "priority"]],
    ["milestone", "Вехи", ["name"]],
  ] as const
).flatMap(([owner, label, columns]) => [
  { name: `${owner}.get`, owner, description: label },
  {
    name: `${owner}.list`,
    owner,
    description: label,
    collection: {
      label,
      space: "Сущности",
      columns,
      schemaOperation: `${owner}.schema`,
      locales: Object.fromEntries(
        ["en", "ru"].map((l) => [
          l,
          JSON.parse(readFileSync(`plugins/entity/${owner}/locales/${l}.json`, "utf8")) as Record<string, string>,
        ]),
      ),
      detail: { operation: `${owner}.get`, inputField: "id", idField: "id", entityField: "entity" },
    },
  },
]);
const TASK_ROWS = [{ id: "t-1", title: "Fix bullets", status: "in_progress", priority: "high" }];
const MILESTONE_ROWS = [{ id: "m-1", name: "M1 Release" }];
const DEFAULTS: Record<string, unknown> = {
  "task.list": { items: TASK_ROWS, total: 1 },
  "milestone.list": { items: MILESTONE_ROWS, total: 1 },
  "milestone.get": { entity: MILESTONE_ROWS[0], outgoing: [], incoming: [] },
};
const makeCtx = (
  op: string,
  onInvoke?: (name: string, input?: unknown) => unknown,
  extra: UiComponentContext["operations"] = [],
): UiComponentContext => ({
  instanceId: "entity-view",
  componentId: "view.collection",
  route: ["collection", op],
  signal: new AbortController().signal,
  component: REGISTRY,
  operations: [...OPS, ...extra],
  invoke: (name, input) =>
    Promise.resolve(onInvoke?.(name, input) ?? DEFAULTS[name] ?? { entity: TASK_ROWS[0], outgoing: [], incoming: [] }),
  renderBlock: () => document.createElement("div"),
  renderComponent: () => Promise.resolve(document.createElement("div")),
});
async function withLocale(lang: "en" | "ru", run: () => Promise<void>): Promise<void> {
  const prev = [document.documentElement.lang, localization(), localStorage.getItem("madarch.language")] as const;
  localStorage.setItem("madarch.language", lang);
  try {
    await bootLocalization({});
    await run();
  } finally {
    installLocalization(prev[1]);
    document.documentElement.lang = prev[0];
    if (prev[2] === null) localStorage.removeItem("madarch.language");
    else localStorage.setItem("madarch.language", prev[2]);
  }
}
async function withWorkspace(run: (root: HTMLElement) => Promise<void>): Promise<void> {
  const [root, prevHash] = [document.createElement("main"), location.hash];
  document.body.append(root);
  try {
    await withLocale("ru", () => run(root));
  } finally {
    const closeBtns = document.body.querySelectorAll<HTMLButtonElement>(".sheet-drawer button[aria-label^='Закрыть']");
    await SharedReact.act(async () => {
      for (const btn of closeBtns) btn.click();
      await flush();
    });
    await SharedReact.act(() => {
      roots.get(root)?.unmount();
    });
    for (const el of document.body.querySelectorAll(".sheet-drawer, [data-radix-portal]")) el.remove();
    sessionStorage.removeItem("madarch.prefetched-object");
    history.replaceState(null, "", prevHash || "#");
    root.remove();
  }
}
const { createRoot } = __modules["react-dom/client"] as typeof import("react-dom/client");
const roots = new WeakMap<HTMLElement, ReturnType<typeof createRoot>>();
const flush = () =>
  new Promise<void>((r) => {
    queueMicrotask(() => {
      queueMicrotask(r);
    });
  });
const mountView = (root: HTMLElement, hash: string, view: typeof CollectionView, ctx: UiComponentContext) =>
  SharedReact.act(async () => {
    roots.get(root)?.unmount();
    history.replaceState(null, "", hash);
    const mounted = createRoot(root);
    roots.set(root, mounted);
    const el = SharedReact.createElement(view, { context: ctx, ...(ctx.props ? { props: ctx.props } : {}) });
    mounted.render(SharedReact.createElement(UiRuntimeContext.Provider, { value: ctx }, el));
    await flush();
  });
const clickByText = async (container: ParentNode, selector: string, needle: string) => {
  const el = [...container.querySelectorAll<HTMLElement>(selector)].find((node) => node.textContent.includes(needle));
  assert.ok(el);
  await SharedReact.act(async () => {
    el.click();
    await flush();
  });
};
const ownerHeaders = [
  ["component.list", "componentKind", "Component kind", "Вид компонента"],
  ["deployment.list", "releaseVersion", "Release version", "Версия релиза"],
  ["diagram.list", "format", "Format", "Формат"],
  ["requirement.list", "statement", "Statement", "Формулировка"],
] as const;
void test("ALX-4993: localizes entity columns through real owner descriptors in RU and EN", async () => {
  const descriptors = await entityDescriptors();
  assert.equal(descriptors.length, 47);
  for (const lang of ["ru", "en"] as const) {
    await withLocale(lang, () => {
      const ctx = { ...makeCtx(""), operations: descriptors };
      for (const { name, collection } of descriptors) {
        assert.ok(collection);
        const cols = new Set(
          collection.titleField ? [collection.titleField, ...collection.columns] : collection.columns,
        );
        for (const col of cols) assert.notEqual(headerLabel(ctx, name, col), col, `${lang}: ${name}/${col}`);
      }
      for (const [op, col, en, ru] of ownerHeaders) assert.equal(headerLabel(ctx, op, col), lang === "ru" ? ru : en);
      return Promise.resolve();
    });
  }
});
void test("Doop entity view: header, type action, single-column inspect, and board inspect", () =>
  withWorkspace(async (root) => {
    await mountView(root, hashHref("collection", "milestone.list"), CollectionView, makeCtx("milestone.list"));
    assert.ok(root.querySelector("header.page-header-entity [data-testid='entity-type-switcher']"));
    assert.equal(root.querySelector("[role='tab']"), null);
    assert.equal(root.querySelector("[data-testid='collection-about-type']")?.textContent.trim(), "О типе");
    assert.ok(root.querySelector('a[href="#collection/milestone.list/m-1"]'));
    await clickByText(root, "tbody td button", "Подробности");
    assert.match(document.body.querySelector(".sheet-drawer")?.textContent ?? "", /M1 Release/);
    const schema = { fieldRules: { title: { type: "text" }, status: { type: "text", values: ["in_progress"] } } };
    const boardCtx = makeCtx("task.list", (op) => (op === "task.schema" ? schema : undefined), [
      { name: "task.schema", owner: "task", description: "Schema" },
    ]);
    const boardHash = `${hashHref("collection", "task.list")}?view=board`;
    await mountView(root, boardHash, CollectionView, boardCtx);
    await clickByText(root, "section button", "Fix bullets");
    assert.equal(location.hash, boardHash);
    const styles = readFileSync("plugins/ui/theme-default/src/styles/index.css", "utf8");
    assert.match(styles, /@layer base\s*\{[^}]*main ul,\s*main ol\s*\{[^}]*\}[^}]*main ul\s*\{\s*list-style:\s*disc;/s);
    assert.match(styles, /\.page-header-entity\s*\{\s*min-block-size:\s*94px;[\s\S]*min-block-size:\s*84px;/);
    assert.match(styles, /\.table-scroll\s*\{\s*max-inline-size:\s*100%;/);
  }));
void test("Doop detail sheet: relations, 15+ ordered fields, no render replaceState, and authorized object fetch without sessionStorage", () =>
  withWorkspace(async (root) => {
    let getCalls = 0;
    const extras = Object.fromEntries(
      Array.from({ length: 14 }, (_, i) => [`extra_${String(i + 1).padStart(2, "0")}`, `v${String(i)}`]),
    );
    const taskCtx = {
      ...makeCtx("task.list", (op, input) => {
        if (op !== "task.get") return undefined;
        if ((input as { id?: string } | undefined)?.id !== "t-1") return null;
        getCalls++;
        return {
          entity: { ...TASK_ROWS[0], zField: "z", aField: "a", ...extras },
          outgoing: [{ id: "e1", relationType: "partOf", fromId: "t-1", toId: "m-1" }],
          incoming: [{ id: "e2", relationType: "blocks", fromId: "t-2", toId: "t-1" }],
        };
      }),
      props: { table: TABLE_CONFIG, statusVariants: STATUS_VARIANTS, presentation: PM.views.catalog.presentation },
    };
    await mountView(root, hashHref("collection", "task.list"), CollectionView, taskCtx);
    await clickByText(root, "tbody td button", "В работе");
    const drawer = [...document.body.querySelectorAll(".sheet-drawer")].at(-1);
    assert.ok(drawer && getCalls === 1);
    assert.equal((history.state as { collectionScroll?: number } | null)?.collectionScroll, undefined);
    assert.match(drawer.textContent, /Исходящие связи.*Часть.*M1 Release.*Входящие связи.*Блокирует/);
    const dt = [...drawer.querySelectorAll("dt")].map((el) => el.textContent.trim());
    assert.deepEqual([dt.length, dt.slice(0, 3), dt.at(-1)], [20, ["Название", "Статус", "Приоритет"], "zField"]);
    await clickByText(drawer, "a", "Открыть полностью");
    await mountView(root, hashHref("collection", "task.list", "t-1"), ObjectPageView, {
      ...taskCtx,
      componentId: "view.object-page",
      route: ["collection", "task.list", "t-1"],
    });
    assert.equal(sessionStorage.getItem("madarch.prefetched-object"), null);
    assert.equal(getCalls, 2);
  }));
