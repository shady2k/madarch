import "../plugins/renderer/mermaid/src/dom-init.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { installLocalization, localization } from "../packages/contracts/i18n/src/index.ts";
import { hashHref, type UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import { bootLocalization } from "../plugins/platform/i18n/src/browser.ts";
import Badge from "../plugins/ui/badge/src/browser.tsx";
import Breadcrumb from "../plugins/ui/breadcrumb/src/browser.tsx";
import Button from "../plugins/ui/button/src/browser.tsx";
import Card from "../plugins/ui/card/src/browser.tsx";
import ChoiceMenu from "../plugins/ui/choice-menu/src/browser.tsx";
import Definitions from "../plugins/ui/definition-list/src/browser.tsx";
import Disclosure from "../plugins/ui/disclosure/src/browser.tsx";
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

const REGISTRY = {
  "ui.badge": Badge,
  "ui.breadcrumb": Breadcrumb,
  "ui.button": Button,
  "ui.card": Card,
  "ui.choice-menu": ChoiceMenu,
  "ui.definition-list": Definitions,
  "ui.disclosure": Disclosure,
  "ui.filter-bar": FilterBar,
  "ui.icon": Icon,
  "ui.input": Input,
  "ui.page-header": PageHeader,
  "ui.sheet": Sheet,
  "ui.table": Table,
  "ui.tabs": Tabs,
};

const OPS: UiComponentContext["operations"] = [
  {
    name: "task.list",
    owner: "task",
    description: "Work items",
    collection: {
      label: "Задачи",
      space: "Сущности",
      columns: ["title", "status", "priority"],
      detail: { operation: "task.get", inputField: "id", idField: "id", entityField: "entity" },
    },
  },
  {
    name: "adr.list",
    owner: "adr",
    description: "Decisions",
    collection: {
      label: "Решения",
      space: "Сущности",
      columns: ["title", "status", "date"],
      detail: { operation: "adr.get", inputField: "id", idField: "id", entityField: "entity" },
    },
  },
];

const TASK_ROWS = [
  { id: "t-1", title: "Fix bullets", status: "in_progress", priority: "high" },
  { id: "t-2", title: "Translate headers", status: "done", priority: "medium" },
];

function makeContext(operation: string, props?: Record<string, unknown>): UiComponentContext {
  return {
    instanceId: "entity-view",
    componentId: "view.collection",
    route: ["collection", operation],
    ...(props ? { props } : {}),
    signal: new AbortController().signal,
    component: createComponentLookup(
      new Map(Object.entries(REGISTRY).map(([name, render]) => [name, { render, framework: "react" }])),
    ),
    operations: OPS,
    invoke: (op, input) => {
      if (op === "task.list") return Promise.resolve({ items: TASK_ROWS, total: TASK_ROWS.length });
      if (op === "task.get") {
        const id = (input as { id?: string }).id;
        return Promise.resolve({ entity: TASK_ROWS.find((row) => row.id === id) ?? TASK_ROWS[0] });
      }
      return Promise.resolve({ items: [], total: 0 });
    },
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
  };
}

async function withLocale(lang: "en" | "ru", run: () => Promise<void>): Promise<void> {
  const prevLang = document.documentElement.lang;
  const prevRuntime = localization();
  const prevStored = localStorage.getItem("madarch.language");
  localStorage.setItem("madarch.language", lang);
  try {
    await bootLocalization({});
    await run();
  } finally {
    installLocalization(prevRuntime);
    document.documentElement.lang = prevLang;
    if (prevStored === null) localStorage.removeItem("madarch.language");
    else localStorage.setItem("madarch.language", prevStored);
  }
}

void test("ALX-4993: collection table localizes column headers in RU and EN without raw keys", async () => {
  await withLocale("ru", async () => {
    const root = document.createElement("div");
    await SharedReact.act(async () => {
      root.append(
        mountReactComponent(
          Table,
          makeContext("task.list", {
            operation: "task.list",
            columns: ["title", "status", "priority"],
            rows: TASK_ROWS,
          }),
        ),
      );
      await Promise.resolve();
    });
    const headers = [...root.querySelectorAll("th")].map((th) => th.textContent.trim());
    assert.deepEqual(headers, ["Название", "Статус", "Приоритет"]);
  });

  await withLocale("en", async () => {
    const root = document.createElement("div");
    await SharedReact.act(async () => {
      root.append(
        mountReactComponent(
          Table,
          makeContext("adr.list", {
            operation: "adr.list",
            columns: ["title", "status", "date"],
            rows: [{ id: "a-1", title: "ADR 1", status: "approved", date: "2026-12-21" }],
          }),
        ),
      );
      await Promise.resolve();
    });
    const headers = [...root.querySelectorAll("th")].map((th) => th.textContent.trim());
    assert.deepEqual(headers, ["Title", "Status", "Date"]);
  });
});

void test("Doop entity view: 94/84px header, type switcher, About type/view, and right detail sheet", async () => {
  await withLocale("ru", async () => {
    const root = document.createElement("main");
    document.body.append(root);
    const prevHash = location.hash;
    try {
      await SharedReact.act(async () => {
        history.replaceState(null, "", hashHref("collection", "task.list"));
        root.replaceChildren(mountReactComponent(CollectionView, makeContext("task.list")));
        await Promise.resolve();
        await Promise.resolve();
      });
      assert.ok(root.querySelector("header.page-header-entity"));
      assert.ok(root.querySelector("[data-testid='entity-type-switcher']"));
      const tabs = [...root.querySelectorAll("[role='tab']")].map((el) => el.textContent.trim());
      assert.deepEqual(tabs, ["Записи", "О типе"]);
      const configure = [...root.querySelectorAll("button")].find((btn) => btn.textContent.includes("Настроить"));
      assert.ok(configure);
      await SharedReact.act(() => {
        configure.click();
      });
      assert.match(root.textContent, /О виде/);
      const badgeButton = root.querySelector<HTMLButtonElement>("tbody td button");
      assert.ok(badgeButton);
      await SharedReact.act(async () => {
        badgeButton.click();
        await Promise.resolve();
      });
      const drawer = document.body.querySelector(".sheet-drawer");
      assert.ok(drawer);
      assert.match(drawer.className, /\binset-0\b/);
      assert.match(drawer.className, /\bsm:right-0\b/);
      assert.match(drawer.textContent, /Fix bullets/);
    } finally {
      history.replaceState(null, "", prevHash || "#");
      root.remove();
    }
  });
});

void test("theme-default layers main list rules and keeps entity header and mobile table scroll rules", () => {
  const styles = readFileSync("plugins/ui/theme-default/src/styles/index.css", "utf8");
  assert.match(styles, /@layer base\s*\{[^}]*main ul,\s*main ol\s*\{[^}]*\}[^}]*main ul\s*\{\s*list-style:\s*disc;/s);
  assert.match(styles, /\.page-header-entity\s*\{\s*min-block-size:\s*94px;/);
  assert.match(styles, /\.page-header-entity\s*\{\s*min-block-size:\s*84px;/);
  assert.match(styles, /\.table-scroll\s*\{\s*max-inline-size:\s*100%;/);
});
