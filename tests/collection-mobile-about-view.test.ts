import "../plugins/renderer/mermaid/src/dom-init.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { installLocalization, localization } from "../packages/contracts/i18n/src/index.ts";
import {
  hashHref,
  type UiChoiceMenuProps,
  type UiComponentContext,
  type UiReactComponentProps,
} from "../packages/contracts/ui/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import { bootLocalization } from "../plugins/platform/i18n/src/browser.ts";
import Badge from "../plugins/ui/badge/src/browser.tsx";
import Breadcrumb from "../plugins/ui/breadcrumb/src/browser.tsx";
import Button from "../plugins/ui/button/src/browser.tsx";
import Card from "../plugins/ui/card/src/browser.tsx";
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

function FakeChoiceMenu({ context, props }: UiReactComponentProps<UiChoiceMenuProps>) {
  const raw = (props ?? context.props) as UiChoiceMenuProps;
  return SharedReact.createElement(
    "div",
    { "data-testid": raw.testId, "data-value": raw.value },
    raw.options.map((opt) =>
      SharedReact.createElement(
        "button",
        {
          key: opt.value,
          type: "button",
          "data-testid": raw.testId ? `${raw.testId}-${opt.value}` : undefined,
          onClick: () => {
            raw.onChange(opt.value);
          },
        },
        opt.label,
      ),
    ),
  );
}

const REGISTRY = createComponentLookup(
  new Map(
    Object.entries({
      "ui.badge": Badge,
      "ui.breadcrumb": Breadcrumb,
      "ui.button": Button,
      "ui.card": Card,
      "ui.choice-menu": FakeChoiceMenu,
      "ui.definition-list": Definitions,
      "ui.filter-bar": FilterBar,
      "ui.icon": Icon,
      "ui.input": Input,
      "ui.page-header": PageHeader,
      "ui.sheet": Sheet,
      "ui.table": Table,
      "ui.tabs": Tabs,
    }).map(([name, render]) => [name, { render, framework: "react" as const }]),
  ),
);

const TASKS = Array.from({ length: 18 }, (_, i) => ({
  id: `tsk-${String(i + 1).padStart(2, "0")}`,
  title: i < 7 ? `Alpha task ${String(i + 1)}` : `Beta task ${String(i + 1)}`,
  status: i < 7 ? "in_progress" : "todo",
  priority: i % 2 === 0 ? "high" : "low",
}));

const OPS: UiComponentContext["operations"] = [
  {
    name: "task.list",
    owner: "task",
    description: "Tasks",
    collection: {
      label: "Задачи",
      space: "Сущности",
      columns: ["title", "status", "priority"],
      locales: {
        en: { "value-in_progress": "In progress", "value-todo": "Todo", "value-high": "High", "value-low": "Low" },
        ru: {
          "value-in_progress": "В работе",
          "value-todo": "К выполнению",
          "value-high": "Высокий",
          "value-low": "Низкий",
        },
      },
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

function makeCtx(): UiComponentContext {
  return {
    instanceId: "test-col",
    componentId: "view.collection",
    route: ["collection", "task.list"],
    signal: new AbortController().signal,
    component: REGISTRY,
    operations: OPS,
    invoke: (name) => Promise.resolve(name === "task.schema" ? SCHEMA : { items: TASKS, total: TASKS.length }),
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
  };
}

async function withLocale(lang: "ru" | "en", run: (root: HTMLElement) => Promise<void>): Promise<void> {
  const [prevLang, prevRuntime, prevStored] = [
    document.documentElement.lang,
    localization(),
    localStorage.getItem("madarch.language"),
  ];
  const [root, prevHash] = [document.createElement("main"), location.hash];
  document.body.append(root);
  localStorage.setItem("madarch.language", lang);
  try {
    await bootLocalization({});
    await run(root);
  } finally {
    for (const el of document.body.querySelectorAll(".sheet-drawer, [data-radix-portal]")) el.remove();
    installLocalization(prevRuntime);
    document.documentElement.lang = prevLang;
    if (prevStored === null) localStorage.removeItem("madarch.language");
    else localStorage.setItem("madarch.language", prevStored);
    history.replaceState(null, "", prevHash || "#");
    root.remove();
  }
}

const flush = () =>
  Promise.resolve()
    .then(() => Promise.resolve())
    .then(() => Promise.resolve());

async function mountAt(root: HTMLElement, hash: string) {
  await SharedReact.act(async () => {
    history.replaceState(null, "", hash);
    root.replaceChildren(mountReactComponent(CollectionView, makeCtx()));
    await flush();
  });
}

async function click(el: Element | null | undefined) {
  assert.ok(el instanceof HTMLElement, "expected clickable element");
  await SharedReact.act(async () => {
    el.click();
    await flush();
  });
}

void test("About view sheet opens from view menu, shows count/reason/metadata, preserves filters across board/list", () =>
  withLocale("ru", async (root) => {
    const startHash = `${hashHref("collection", "task.list")}?view=board&q=Alpha&facet.status=in_progress`;
    await mountAt(root, startHash);
    assert.ok(root.querySelector("[data-testid='mobile-filters-trigger']")?.textContent.includes("1"));
    await click(root.querySelector("[data-testid='view-menu-__about__']"));
    const panel = document.body.querySelector("[data-testid='about-view-panel']");
    assert.ok(panel, "about view panel must open");
    assert.equal(panel.querySelector("[data-testid='about-view-count']")?.textContent, "7 из 18");
    const reason = panel.querySelector("[data-testid='about-view-reason']")?.textContent ?? "";
    assert.match(reason, /Выбран вручную \(Доска\)/);
    const text = panel.textContent;
    assert.match(text, /Задачи \(task\.list\).*Сущности/);
    assert.match(text, /Поиск: «Alpha».*Статус: В работе/);
    assert.match(text, /Колонки по полю «Статус»/);
    assert.match(text, /Название, Статус, Приоритет/);
    await click(panel.querySelector("[data-testid='about-view-switch-list']"));
    assert.match(location.hash, /view=list/);
    assert.match(location.hash, /q=Alpha/);
    assert.match(location.hash, /facet\.status=in_progress/);
    assert.equal(panel.querySelector("[data-testid='about-view-count']")?.textContent, "7 из 18");
    await click(document.body.querySelector(".sheet-drawer button[aria-label='Закрыть']"));
    assert.equal(document.body.querySelector("[data-testid='about-view-panel']"), null);
    assert.equal(root.querySelectorAll("[data-testid='mobile-record-row']").length, 7);
    assert.match(location.hash, /q=Alpha/);
    assert.match(location.hash, /facet\.status=in_progress/);
  }));

function assertFirstMobileRowEn(rows: NodeListOf<Element>): void {
  assert.equal(rows.length, 18);
  const first = rows[0];
  assert.ok(first);
  assert.ok(first.querySelector("a[href='#collection/task.list/tsk-01']"));
  assert.match(first.textContent, /In progress/);
  assert.match(first.textContent, /High/);
}

void test("Mobile list renders all rows with localized badges and default view reason in EN", () =>
  withLocale("en", async (root) => {
    await mountAt(root, hashHref("collection", "task.list"));
    assertFirstMobileRowEn(root.querySelectorAll("[data-testid='mobile-record-row']"));
    await click(root.querySelector("[data-testid='view-menu-mobile-__about__']"));
    const panel = document.body.querySelector("[data-testid='about-view-panel']");
    assert.ok(panel);
    assert.equal(panel.querySelector("[data-testid='about-view-count']")?.textContent, "18 of 18");
    assert.match(panel.querySelector("[data-testid='about-view-reason']")?.textContent ?? "", /Default view/);
    assert.match(panel.textContent, /No active filters/);
    assert.match(panel.textContent, /Source order/);
  }));

void test("Mobile filters sheet opens and toggles facet without losing query", () =>
  withLocale("ru", async (root) => {
    await mountAt(root, `${hashHref("collection", "task.list")}?q=Alpha`);
    await click(root.querySelector("[data-testid='mobile-filters-trigger']"));
    const sheet = document.body.querySelector(".sheet-drawer");
    assert.ok(sheet, "filters sheet must open");
    const chip = [...sheet.querySelectorAll("button")].find((b) => b.textContent.trim() === "В работе");
    await click(chip);
    assert.match(location.hash, /q=Alpha/);
    assert.match(location.hash, /facet\.status=in_progress/);
    assert.equal(root.querySelectorAll("[data-testid='mobile-record-row']").length, 7);
    await click(sheet.querySelector("button[aria-label='Закрыть фильтры']"));
    assert.equal(document.body.querySelector(".sheet-drawer"), null);
  }));
