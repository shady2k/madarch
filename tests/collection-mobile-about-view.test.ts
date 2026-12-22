import "../plugins/renderer/mermaid/src/dom-init.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { installLocalization, localization } from "../packages/contracts/i18n/src/index.ts";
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
import Tabs from "../plugins/ui/tabs/src/browser.tsx";
import CollectionView from "../plugins/view/collection/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const REGISTRY = createComponentLookup(
  new Map(
    Object.entries({
      "ui.badge": Badge,
      "ui.breadcrumb": Breadcrumb,
      "ui.button": Button,
      "ui.card": Card,
      "ui.choice-menu": ChoiceMenu,
      "ui.definition-list": Definitions,
      "ui.filter-bar": FilterBar,
      "ui.icon": Icon,
      "ui.input": Input,
      "ui.page-header": PageHeader,
      "ui.sheet": Sheet,
      "ui.table": Table,
      "ui.tabs": Tabs,
    }).map(([k, render]) => [k, { render, framework: "react" as const }]),
  ),
);
const makeTasks = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: `tsk-${String(i + 1).padStart(3, "0")}`,
    title: i < 7 ? `Alpha task ${String(i + 1)}` : `Beta task ${String(i + 1)}`,
    status: i < 7 ? "in_progress" : "todo",
    priority: i % 2 === 0 ? "high" : "low",
  }));
const TASKS = makeTasks(18);
const RU_VAL = {
  "value-in_progress": "В работе",
  "value-todo": "К выполнению",
  "value-high": "Высокий",
  "value-low": "Низкий",
};
const EN_VAL = { "value-in_progress": "In progress", "value-todo": "Todo", "value-high": "High", "value-low": "Low" };
const OPS: UiComponentContext["operations"] = [
  {
    name: "task.list",
    owner: "task",
    description: "Tasks",
    collection: {
      label: "Задачи",
      space: "Сущности",
      columns: ["title", "status", "priority"],
      locales: { en: EN_VAL, ru: RU_VAL },
      detail: { operation: "task.get", inputField: "id", idField: "id", entityField: "entity" },
    },
  },
  { name: "task.schema", owner: "task", description: "Task schema" },
];
const SCHEMA = {
  fieldRules: {
    title: { type: "text" },
    status: { type: "text", values: ["in_progress", "todo"] },
    priority: { type: "text", values: ["high", "low"] },
  },
};
const makeCtx = (
  items = TASKS,
  total = items.length,
  props?: Readonly<Record<string, unknown>>,
): UiComponentContext => ({
  instanceId: "test-col",
  componentId: "view.collection",
  route: ["collection", "task.list"],
  signal: new AbortController().signal,
  component: REGISTRY,
  operations: OPS,
  ...(props ? { props } : {}),
  invoke: (n) =>
    Promise.resolve(n === "task.schema" ? SCHEMA : n === "task.get" ? { entity: items[0] } : { items, total }),
  renderBlock: () => document.createElement("div"),
  renderComponent: () => Promise.resolve(document.createElement("div")),
});
async function withEnv(lang: "ru" | "en", desktop: boolean, run: (root: HTMLElement) => Promise<void>): Promise<void> {
  const [prevLang, prevRt, prevStored, prevMatch, prevHash] = [
    document.documentElement.lang,
    localization(),
    localStorage.getItem("madarch.language"),
    window.matchMedia,
    location.hash,
  ];
  const mql = (query: string) => ({
    matches: query.includes("min-width: 700px") ? desktop : false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  });
  Object.defineProperty(window, "matchMedia", { configurable: true, value: mql });
  const root = document.createElement("main");
  document.body.append(root);
  localStorage.setItem("madarch.language", lang);
  try {
    await bootLocalization({});
    await run(root);
  } finally {
    await SharedReact.act(() => {
      roots.get(root)?.unmount();
    });
    Object.defineProperty(window, "matchMedia", { configurable: true, value: prevMatch });
    installLocalization(prevRt);
    document.documentElement.lang = prevLang;
    if (prevStored === null) localStorage.removeItem("madarch.language");
    else localStorage.setItem("madarch.language", prevStored);
    history.replaceState(null, "", prevHash || "#");
    root.remove();
  }
}
const { createRoot } = __modules["react-dom/client"] as typeof import("react-dom/client");
const roots = new WeakMap<HTMLElement, ReturnType<typeof createRoot>>();
const flush = () =>
  Promise.resolve()
    .then(() => Promise.resolve())
    .then(() => Promise.resolve());
const mountAt = (root: HTMLElement, hash: string, ctx = makeCtx()) =>
  SharedReact.act(async () => {
    roots.get(root)?.unmount();
    history.replaceState(null, "", hash);
    const mounted = createRoot(root);
    roots.set(root, mounted);
    const h = SharedReact.createElement;
    mounted.render(h(UiRuntimeContext.Provider, { value: ctx }, h(CollectionView, { context: ctx })));
    await flush();
  });
const click = async (el: Element | null | undefined) => {
  assert.ok(el instanceof HTMLElement);
  await SharedReact.act(async () => {
    el.click();
    await flush();
  });
};
const pressKey = (target: Element | Document, key: string) =>
  SharedReact.act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    await flush();
  });
const waitForFocus = async (expected: Element | null, msg: string) => {
  for (let i = 0; i < 20 && document.activeElement !== expected; i += 1) await new Promise((r) => setTimeout(r, 0));
  assert.equal(document.activeElement, expected, msg);
};
async function openAbout(trigger: Element | null, itemId: string): Promise<Element> {
  assert.ok(trigger instanceof HTMLElement);
  trigger.focus();
  await SharedReact.act(async () => {
    trigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }));
    await flush();
  });
  await click(document.body.querySelector(`[data-testid='${itemId}']`));
  const panel = document.body.querySelector("[data-testid='about-view-panel']");
  assert.ok(panel);
  return panel;
}
const drawer = () => document.body.querySelector(".sheet-drawer");
const esc = () => pressKey(drawer() ?? document, "Escape");
const textBtn = (root: ParentNode, label: string) =>
  [...root.querySelectorAll("button")].find((b) => b.textContent.trim() === label);
const aboutCount = (p: Element | null) => p?.querySelector("[data-testid='about-view-count']")?.textContent;
void test("Desktop: single table render, real menu About View, subtle overlay, focus return, detail unchanged", () =>
  withEnv("ru", true, async (root) => {
    await mountAt(root, `${hashHref("collection", "task.list")}?view=board&q=Alpha&facet.status=in_progress`);
    const trigger = root.querySelector("[data-testid='view-menu']");
    const panel = await openAbout(trigger, "view-menu-__about__");
    assert.ok(panel.closest(".sheet-drawer")?.classList.contains("sheet-overlay-subtle"));
    assert.equal(aboutCount(panel), "7 из 18");
    assert.match(
      panel.querySelector("[data-testid='about-view-reason']")?.textContent ?? "",
      /Выбран вручную \(Доска\)/,
    );
    await click(panel.querySelector("[data-testid='about-view-switch-list']"));
    assert.match(location.hash, /view=list.*q=Alpha.*facet\.status=in_progress/);
    assert.equal(root.querySelectorAll("table.ui-table tbody tr").length, 7);
    assert.equal(root.querySelector("[data-testid='mobile-record-list']"), null);
    await esc();
    await waitForFocus(trigger, "Escape restores desktop view menu focus");
    await click(root.querySelector("tbody td button"));
    assert.ok(!drawer()?.classList.contains("sheet-overlay-subtle"));
    await esc();
  }));
void test("Mobile: single list render, real menu focus return, filters sheet Escape focus return", () =>
  withEnv("en", false, async (root) => {
    await mountAt(root, `${hashHref("collection", "task.list")}?q=Alpha`);
    assert.equal(root.querySelector("table.ui-table"), null);
    assert.equal(root.querySelectorAll("[data-testid='mobile-record-row']").length, 7);
    const viewBtn = root.querySelector("[data-testid='view-menu-mobile']");
    assert.equal(aboutCount(await openAbout(viewBtn, "view-menu-mobile-__about__")), "7 of 18");
    await esc();
    await waitForFocus(viewBtn, "Escape restores mobile view menu focus");
    const filterBtn = root.querySelector<HTMLElement>("[data-testid='mobile-filters-trigger']");
    filterBtn?.focus();
    await click(filterBtn);
    const sheet = drawer();
    assert.ok(sheet);
    await click(textBtn(sheet, "In progress"));
    assert.match(location.hash, /q=Alpha.*facet\.status=in_progress/);
    await esc();
    assert.equal(drawer(), null);
    await waitForFocus(filterBtn, "Escape restores Filters trigger focus");
  }));
void test("Embedded mobile collection keeps filter bar visible and list keeps server total when items < total", () =>
  withEnv("ru", false, async (root) => {
    await mountAt(
      root,
      hashHref("collection", "milestone.list", "m-1"),
      makeCtx(TASKS, 18, { operation: "task.list", rows: TASKS }),
    );
    const bar = root.querySelector(".ui-filter-bar");
    assert.ok(bar && !bar.closest(".hidden"));
    await click(textBtn(bar, "В работе"));
    assert.equal(root.querySelectorAll("[data-testid='mobile-record-row']").length, 7);
    await mountAt(root, hashHref("collection", "task.list"), makeCtx(makeTasks(100), 101));
    assert.match(root.textContent, /100 из 101/);
    assert.equal(
      aboutCount(await openAbout(root.querySelector("[data-testid='view-menu-mobile']"), "view-menu-mobile-__about__")),
      "100 из 101",
    );
    await esc();
  }));
