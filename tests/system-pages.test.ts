import "../plugins/renderer/mermaid/src/dom-init.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { installLocalization, type Localization } from "../packages/contracts/i18n/src/index.ts";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import type { UiPageDefinition } from "../packages/contracts/ui/src/index.ts";
import { mountWorkspaceRoot } from "../plugins/interface/web/src/react-mount.tsx";
import { UiRuntimeContext } from "../plugins/interface/web/src/react-registry.tsx";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import { buildRootContext } from "../plugins/interface/web/src/workspace-node-hooks.ts";
import { translateNavPages } from "../plugins/interface/web/src/translate-operations.ts";
import AlertPlugin from "../plugins/ui/alert/src/browser.tsx";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import ChoiceMenuPlugin from "../plugins/ui/choice-menu/src/browser.tsx";
import DisclosurePlugin from "../plugins/ui/disclosure/src/browser.tsx";
import FormPlugin from "../plugins/ui/form/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";
import SearchPlugin from "../plugins/ui/search/src/browser.tsx";
import SheetPlugin from "../plugins/ui/sheet/src/browser.tsx";
import ShellPlugin from "../plugins/ui/shell/src/browser.tsx";
import SkeletonPlugin from "../plugins/ui/skeleton/src/browser.tsx";
import SpaceSwitcherPlugin from "../plugins/ui/space-switcher/src/browser.tsx";
import TabsPlugin from "../plugins/ui/tabs/src/browser.tsx";
import TextareaPlugin from "../plugins/ui/textarea/src/browser.tsx";
import SidebarPlugin from "../plugins/nav/sidebar/src/browser.tsx";
import CatalogView from "../plugins/view/catalog/src/browser.tsx";
import { createCatalog } from "../plugins/view/catalog/src/index.ts";
import GlossaryView from "../plugins/view/glossary/src/browser.tsx";
import { createGlossary } from "../plugins/view/glossary/src/index.ts";
import SettingsView from "../plugins/view/settings/src/browser.tsx";
import { createSettings } from "../plugins/view/settings/src/index.ts";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
type Call = { op: string; input: unknown };
const col = (space: string, label: string) => ({ space, label, columns: ["title"] });
const op = (name: string, owner: string, c?: ReturnType<typeof col>): OperationDescriptor => ({
  name,
  owner,
  description: name,
  ...(c ? { collection: c } : {}),
});
const OPS = [
  op("task.list", "task", col("Entities", "Tasks")),
  op("task.schema", "task"),
  op("glossary-term.list", "glossary-term", col("Entities", "Glossary")),
  op("glossary-term.schema", "glossary-term"),
  op("glossary-term.get", "glossary-term"),
  op("glossary-term.create", "glossary-term"),
  op("graph.counts", "graph-operations"),
  op("workspace.current", "workspace"),
  op("workspace.update-settings", "workspace"),
  op("template.state", "product-management"),
  op("marketplace.list", "marketplace"),
];
const WIDGETS = [
  ["ui.shell", ShellPlugin],
  ["ui.button", ButtonPlugin],
  ["ui.badge", BadgePlugin],
  ["ui.input", InputPlugin],
  ["ui.icon", IconPlugin],
  ["ui.search", SearchPlugin],
  ["ui.space-switcher", SpaceSwitcherPlugin],
  ["nav.sidebar", SidebarPlugin],
  ["ui.sheet", SheetPlugin],
  ["ui.choice-menu", ChoiceMenuPlugin],
  ["ui.tabs", TabsPlugin],
  ["ui.page-header", PageHeaderPlugin],
  ["ui.skeleton", SkeletonPlugin],
  ["ui.form", FormPlugin],
  ["ui.field-label", FormPlugin],
  ["ui.textarea", TextareaPlugin],
  ["ui.alert", AlertPlugin],
  ["ui.disclosure", DisclosurePlugin],
  ["view.catalog", CatalogView],
  ["view.glossary", GlossaryView],
  ["view.settings", SettingsView],
] as const;
const REPLIES: Readonly<Record<string, unknown>> = {
  "graph.counts": { "task.list": 18, "glossary-term.list": 5 },
  "glossary-term.schema": {
    fields: ["identifier", "name"],
    fieldRules: { identifier: { type: "text" } },
    relations: { out: ["defines"] },
  },
  "task.schema": {
    fields: ["title", "status"],
    fieldRules: { status: { type: "enum" } },
    relations: { out: ["blocks"] },
  },
  "glossary-term.list": {
    items: [{ id: "t1", identifier: "T-001", name: "Entity", definition: "Core", status: "active" }],
  },
  "glossary-term.get": { outgoing: [], incoming: [] },
  "workspace.current": {
    workspace: { id: "w1", name: "madarch", template: "product-management", contentLanguage: "en", plugins: [] },
  },
  "template.state": { applied: false, state: null, preset: { id: "product-management", title: "PM" } },
  "marketplace.list": { plugins: [{ id: "system.entity.adr", title: "ADRs", category: "entity" }], sources: [] },
};
function makeI18n(initial: "ru" | "en"): Localization {
  let lang: string = initial;
  const listeners = new Set<() => void>();
  return {
    language: () => lang,
    languages: () => ["ru", "en"],
    select: (code) => {
      lang = code;
      for (const listener of listeners) listener();
    },
    subscribe: (fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    translate: (_ns, dicts, key, vals) =>
      (dicts[lang]?.[key] ?? dicts.en?.[key] ?? key).replace(/{{\s*([\w-]+)\s*}}/g, (m, k: string) =>
        vals && Object.hasOwn(vals, k) ? String(vals[k]) : m,
      ),
  };
}
function collectPages(): readonly UiPageDefinition[] {
  return [createCatalog(), createGlossary(), createSettings()].flatMap((plugin) => {
    let rows: readonly { slot: string; page?: UiPageDefinition }[] = [];
    const provide = (_t: unknown, v: unknown) => {
      rows = v as typeof rows;
    };
    void plugin.setup({ provide } as never);
    return rows.flatMap((item) => (item.slot === "page" && item.page ? [item.page] : []));
  });
}
function makeSlots() {
  const react = { slot: "component", version: "1.0.0", framework: "react" } as const;
  return loadSlots([
    ...collectPages().map((page, i) => ({
      slot: "page" as const,
      version: "1.0.0",
      url: `/p${String(i)}.js`,
      pageId: page.id,
      page,
    })),
    ...WIDGETS.map(([id, render], i) => ({ ...react, url: `/c${String(i)}.js`, componentId: id, render })),
  ]);
}
async function mount(id: string, route: readonly string[], lang: "ru" | "en", calls: Call[] = []) {
  installLocalization(makeI18n(lang));
  const slots = makeSlots();
  const invoke = (name: string, input: unknown) => {
    calls.push({ op: name, input });
    if (name === "workspace.update-settings") return Promise.resolve({ outcome: "committed", value: input });
    return Promise.resolve(REPLIES[name] ?? {});
  };
  const extra = { route, pages: translateNavPages(slots.navPages), reload: () => undefined };
  const ctx = buildRootContext(slots, id, { operations: OPS, signal: new AbortController().signal }, invoke, extra);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const el = SharedReact.createElement(
    UiRuntimeContext.Provider,
    { value: ctx },
    SharedReact.createElement(slots.component(id), { context: ctx }),
  );
  await SharedReact.act(async () => {
    mountWorkspaceRoot(host, el);
    await new Promise((r) => setTimeout(r, 15));
  });
  return {
    host,
    text: () => host.textContent,
    stop: () => {
      host.remove();
      installLocalization(undefined);
    },
  };
}
const clean = (s: string) => {
  assert.doesNotMatch(s, /\b(all-areas|open-glossary|about-type|tab-personal|tab-admin|catalog-add-soon)\b/);
  assert.doesNotMatch(s, /\{\{[^}]+\}\}/);
};
void test("catalog and glossary render live data in RU and EN", async () => {
  for (const [id, route, lang, expectText] of [
    ["view.catalog", ["catalog"], "ru", "Каталог сущностей"],
    ["view.catalog", ["catalog"], "en", "Entity catalog"],
    ["view.glossary", ["glossary"], "ru", "Активен"],
    ["view.glossary", ["glossary"], "en", "Active"],
  ] as const) {
    const view = await mount(id, route, lang);
    try {
      assert.ok(view.text().includes(expectText));
      clean(view.text());
    } finally {
      view.stop();
    }
  }
});
void test("settings updates contentLanguage, toggles theme, and sidebar links new routes", async () => {
  const calls: Call[] = [];
  location.hash = "#settings?tab=admin";
  const admin = await mount("view.settings", ["settings"], "ru", calls);
  try {
    assert.ok(admin.text().includes("madarch") && admin.text().includes("ADRs") && admin.text().includes("Выключен"));
    clean(admin.text());
    await SharedReact.act(() => {
      [...admin.host.querySelectorAll("button")].find((b) => b.textContent === "Русский")?.click();
    });
    await SharedReact.act(async () => {
      [...admin.host.querySelectorAll("button")].find((b) => b.textContent === "Сохранить")?.click();
      await new Promise((r) => setTimeout(r, 15));
    });
    assert.ok(calls.some((c) => c.op === "workspace.update-settings"));
  } finally {
    location.hash = "";
    admin.stop();
  }
  const personal = await mount("view.settings", ["settings"], "en");
  try {
    await SharedReact.act(() => {
      [...personal.host.querySelectorAll("button")].find((b) => b.textContent === "Dark")?.click();
    });
    assert.equal(document.documentElement.dataset.theme, "dark");
  } finally {
    delete document.documentElement.dataset.theme;
    localStorage.removeItem("madarch.color-theme");
    personal.stop();
  }
  const nav = await mount("nav.sidebar", ["catalog"], "ru");
  try {
    const hrefs = [...nav.host.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    assert.ok(hrefs.includes("#catalog") && hrefs.includes("#glossary") && hrefs.includes("#settings"));
    assert.equal(hrefs.includes("#automations"), false);
  } finally {
    nav.stop();
  }
});
