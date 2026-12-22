import "../plugins/renderer/mermaid/src/dom-init.ts";
import assert from "node:assert/strict";
import { installLocalization, localization } from "../packages/contracts/i18n/src/index.ts";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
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

const UI = {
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
};
const REGISTRY = createComponentLookup(
  new Map(Object.entries(UI).map(([k, render]) => [k, { render, framework: "react" as const }])),
);

export const TASKS = Array.from({ length: 18 }, (_, i) => ({
  id: `tsk-${String(i + 1).padStart(3, "0")}`,
  title: i < 7 ? `Alpha task ${String(i + 1)}` : `Beta task ${String(i + 1)}`,
  status: i < 7 ? "in_progress" : "todo",
  priority: i % 2 === 0 ? "high" : "low",
}));
const LOC = {
  en: { title: "Task", "value-in_progress": "In progress", "value-todo": "Todo" },
  ru: { title: "Задача", "value-in_progress": "В работе", "value-todo": "К выполнению" },
};
export const TASK_OP: UiComponentContext["operations"][number] = {
  name: "task.list",
  owner: "task",
  description: "Tasks",
  collection: { label: "Задачи", space: "Сущности", columns: ["title", "status", "priority"], locales: LOC },
};
const NOTE_OP = {
  name: "note.list",
  owner: "note",
  description: "Notes",
  collection: { label: "Заметки", space: "Сущности", columns: ["title"] },
};
export const BOTH_OPS: UiComponentContext["operations"] = [
  TASK_OP,
  NOTE_OP,
  { name: "task.schema", owner: "task", description: "Schema" },
];
const SCHEMA = {
  fieldRules: { title: { type: "text" }, status: { type: "text", values: ["in_progress", "todo"] } },
};

export function makeCtx(
  ops: UiComponentContext["operations"],
  routeOp = "task.list",
  rows: readonly Record<string, unknown>[] = TASKS,
  props?: Readonly<Record<string, unknown>>,
): UiComponentContext {
  return {
    instanceId: "test-col-doop",
    componentId: "view.collection",
    route: ["collection", routeOp],
    signal: new AbortController().signal,
    component: REGISTRY,
    operations: ops,
    ...(props ? { props } : {}),
    invoke: (n) => Promise.resolve(n.endsWith(".schema") ? SCHEMA : { items: rows, total: rows.length }),
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
  };
}

const { createRoot } = __modules["react-dom/client"] as typeof import("react-dom/client");
const roots = new WeakMap<HTMLElement, ReturnType<typeof createRoot>>();
const flush = () =>
  new Promise<void>((resolve) => {
    queueMicrotask(() => {
      queueMicrotask(resolve);
    });
  });
export const mountAt = (root: HTMLElement, hash: string, ctx: UiComponentContext) =>
  SharedReact.act(async () => {
    roots.get(root)?.unmount();
    history.replaceState(null, "", hash);
    const mounted = createRoot(root);
    roots.set(root, mounted);
    const h = SharedReact.createElement;
    mounted.render(h(UiRuntimeContext.Provider, { value: ctx }, h(CollectionView, { context: ctx })));
    await flush();
  });
export const navigateWithinMount = (hash: string) =>
  SharedReact.act(async () => {
    history.replaceState(history.state, "", hash);
    window.dispatchEvent(new Event("hashchange"));
    await flush();
  });
export const click = async (el: Element | null | undefined) => {
  assert.ok(el instanceof HTMLElement);
  await SharedReact.act(async () => {
    el.click();
    await flush();
  });
};
export const esc = () =>
  SharedReact.act(async () => {
    const target = document.body.querySelector(".sheet-drawer") ?? document;
    target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await flush();
  });
export async function openAbout(trigger: Element | null, itemId: string): Promise<Element> {
  assert.ok(trigger instanceof HTMLElement);
  await SharedReact.act(async () => {
    trigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }));
    await flush();
  });
  await click(document.body.querySelector(`[data-testid="${itemId}"]`));
  const panel = document.body.querySelector('[data-testid="about-view-panel"]');
  assert.ok(panel);
  return panel;
}

export async function withEnv(
  desktop: boolean,
  run: (root: HTMLElement) => Promise<void>,
  language = "ru",
): Promise<void> {
  const prev = [
    document.documentElement.lang,
    localization(),
    localStorage.getItem("madarch.language"),
    window.matchMedia,
    location.hash,
  ] as const;
  const noop = () => {};
  const mql = (q: string) => ({
    matches: q.includes("700px") && desktop,
    media: q,
    addEventListener: noop,
    removeEventListener: noop,
  });
  Object.defineProperty(window, "matchMedia", { configurable: true, value: mql });
  const root = document.createElement("main");
  document.body.append(root);
  localStorage.setItem("madarch.language", language);
  try {
    await bootLocalization({});
    await run(root);
  } finally {
    await esc();
    await SharedReact.act(() => {
      roots.get(root)?.unmount();
    });
    Object.defineProperty(window, "matchMedia", { configurable: true, value: prev[3] });
    installLocalization(prev[1]);
    document.documentElement.lang = prev[0];
    if (prev[2] === null) localStorage.removeItem("madarch.language");
    else localStorage.setItem("madarch.language", prev[2]);
    history.replaceState(null, "", prev[4] || "#");
    root.remove();
  }
}
