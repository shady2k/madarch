import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { installLocalization, type Localization } from "../packages/contracts/i18n/src/index.ts";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import { __modules } from "../plugins/interface/web/src/platform-runtime.ts";
import { UiRuntimeContext } from "../plugins/interface/web/src/react-registry.tsx";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import { buildRootContext } from "../plugins/interface/web/src/workspace-node-hooks.ts";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import CardPlugin from "../plugins/ui/card/src/browser.tsx";
import DisclosurePlugin from "../plugins/ui/disclosure/src/browser.tsx";
import FormPlugin from "../plugins/ui/form/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";
import SkeletonPlugin from "../plugins/ui/skeleton/src/browser.tsx";
import TextareaPlugin from "../plugins/ui/textarea/src/browser.tsx";
import SettingsView from "../plugins/page/settings/src/browser.tsx";
import SettingsSidebar from "../plugins/page/settings/src/sidebar.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { createRoot } = __modules["react-dom/client"] as {
  readonly createRoot: (el: Element) => { render(node: unknown): void; unmount(): void };
};

const op = (name: string, owner: string): OperationDescriptor => ({ name, owner, description: name });
const ADMIN_OPS = [
  op("workspace.current", "workspace"),
  op("workspace.update-settings", "workspace"),
  op("template.state", "product-management"),
  op("marketplace.list", "marketplace"),
  op("pairing.approve", "auth"),
];
const USER_OPS = [op("workspace.current", "workspace")];

const DATA: Readonly<Record<string, unknown>> = {
  "workspace.current": {
    workspace: {
      id: "madarch",
      name: "madarch",
      template: "product-management",
      contentLanguage: "en",
      translationLanguages: ["en"],
    },
  },
  "template.state": { applied: false, state: null, preset: { id: "product-management", title: "Product management" } },
  "marketplace.list": {
    plugins: [{ id: "system.entity.adr", title: "ADRs", category: "entity" }],
    sources: [{ id: "team", label: "Team", url: "https://catalog.example/team" }],
  },
};

const WIDGETS = Object.entries({
  "ui.badge": BadgePlugin,
  "ui.button": ButtonPlugin,
  "ui.card": CardPlugin,
  "ui.disclosure": DisclosurePlugin,
  "ui.field-label": FormPlugin,
  "ui.form": FormPlugin,
  "ui.icon": IconPlugin,
  "ui.input": InputPlugin,
  "ui.page-header": PageHeaderPlugin,
  "ui.skeleton": SkeletonPlugin,
  "ui.textarea": TextareaPlugin,
  "page.settings": SettingsView,
  "page.settings.sidebar": SettingsSidebar,
});

function makeI18n(lang: "ru" | "en" = "ru"): Localization {
  return {
    language: () => lang,
    languages: () => ["ru", "en"],
    select: () => undefined,
    subscribe: () => () => undefined,
    translate: (_ns, dicts, key, vals) =>
      (dicts[lang]?.[key] ?? dicts.en?.[key] ?? key).replace(/{{\s*([\w-]+)\s*}}/g, (m, k: string) =>
        vals && Object.hasOwn(vals, k) ? String(vals[k]) : m,
      ),
  };
}

const TEST_EXTRA = {
  route: ["settings"],
  pages: [
    { pageId: "home", href: "#", page: { id: "home", title: "Главная", nav: { section: "top" as const }, nodes: [] } },
    {
      pageId: "events",
      href: "#events",
      page: {
        id: "events",
        title: "События",
        nav: { section: "bottom" as const, anyOperation: ["events.list"] },
        nodes: [],
      },
    },
  ],
  reload: () => undefined,
};

async function mountComponent(
  componentId: string,
  operations: readonly OperationDescriptor[] = ADMIN_OPS,
  lang: "ru" | "en" = "ru",
  calls?: string[],
) {
  installLocalization(makeI18n(lang));
  const react = { slot: "component", version: "1.0.0", framework: "react" } as const;
  const slots = loadSlots(
    WIDGETS.map(([id, render], i) => ({ ...react, url: `/c${String(i)}.js`, componentId: id, render })),
  );
  const invoke = (name: string) => (calls?.push(name), Promise.resolve(DATA[name] ?? {}));
  const ctx = buildRootContext(
    slots,
    componentId,
    { operations, signal: new AbortController().signal },
    invoke,
    TEST_EXTRA,
  );
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await SharedReact.act(async () => {
    const body = SharedReact.createElement(slots.component(componentId), { context: ctx });
    root.render(SharedReact.createElement(UiRuntimeContext.Provider, { value: ctx }, body));
    await new Promise((r) => setTimeout(r, 15));
  });
  const stop = async () => {
    await SharedReact.act(() => {
      root.unmount();
    });
    host.remove();
    installLocalization(undefined);
  };
  return { host, stop };
}

function sectionByTitle(host: HTMLElement, title: string): HTMLElement {
  const found = [...host.querySelectorAll("section")].find((s) => s.querySelector("h2")?.textContent.trim() === title);
  assert.ok(found, `missing section ${title}`);
  return found;
}

void test("settings sidebar replaces left menu with back link, personal and admin groups", async () => {
  location.hash = "#settings?section=plugins";
  const view = await mountComponent("page.settings.sidebar", ADMIN_OPS);
  try {
    const back = view.host.querySelector<HTMLAnchorElement>(`[data-testid="settings-back-to-space"]`);
    assert.ok(back);
    assert.equal(back.getAttribute("href"), "#");
    assert.equal(back.textContent.trim(), "Назад к пространству");
    const personal = [...view.host.querySelectorAll(`[data-settings-group="personal"] [data-settings-nav]`)].map((el) =>
      el.textContent.trim(),
    );
    const admin = [...view.host.querySelectorAll(`[data-settings-group="admin"] [data-settings-nav]`)].map((el) =>
      el.textContent.trim(),
    );
    assert.deepEqual(personal, ["Интерфейс"]);
    assert.deepEqual(admin, ["Пространство", "Навигация", "Подключение", "Плагины", "Каталоги плагинов"]);
    const active = view.host.querySelector(`[data-settings-nav="plugins"]`);
    assert.equal(active?.getAttribute("aria-current"), "page");
  } finally {
    location.hash = "";
    await view.stop();
  }
});

void test("settings sidebar hides admin group for non-admin users", async () => {
  location.hash = "#settings";
  const view = await mountComponent("page.settings.sidebar", USER_OPS);
  try {
    assert.ok(view.host.querySelector(`[data-settings-group="personal"]`));
    assert.equal(view.host.querySelector(`[data-settings-group="admin"]`), null);
  } finally {
    location.hash = "";
    await view.stop();
  }
});

void test("settings root shows mobile card list and removes entity catalog button and tabs", async () => {
  location.hash = "#settings";
  const view = await mountComponent("page.settings", ADMIN_OPS);
  try {
    assert.equal(view.host.textContent.includes("Каталог сущностей"), false);
    assert.equal(view.host.querySelector(`[role="tablist"]`), null);
    const mobileList = view.host.querySelector(`[data-testid="settings-mobile-list"]`);
    assert.ok(mobileList);
    const links = [...mobileList.querySelectorAll<HTMLAnchorElement>(`a[href^="#settings?section="]`)];
    const cards = links.map((el) => new URLSearchParams(el.getAttribute("href")?.split("?")[1] ?? "").get("section"));
    assert.deepEqual(cards, ["interface", "space", "navigation", "pairing", "plugins", "catalogs"]);
    assert.ok(links.every((el) => el.className.includes("focus-visible:ring-2")));
  } finally {
    location.hash = "";
    await view.stop();
  }
});

void test("each admin section renders individually without vertical wall or duplicate catalogs", async () => {
  const cases: readonly [string, readonly string[]][] = [
    ["space", ["Пространство", "Языки"]],
    ["navigation", ["Навигация"]],
    ["pairing", ["Подключение CLI / MCP"]],
    ["plugins", ["Плагины сущностей"]],
    ["catalogs", ["Каталоги плагинов"]],
  ];
  for (const [id, expectedHeadings] of cases) {
    location.hash = `#settings?section=${id}`;
    const view = await mountComponent("page.settings", ADMIN_OPS);
    try {
      const panel = view.host.querySelector<HTMLElement>(`[data-testid="settings-section-panel"]`);
      assert.ok(panel);
      const headings = [...panel.querySelectorAll("h2")].map((h) => h.textContent.trim());
      assert.deepEqual(headings, expectedHeadings);
      assert.ok(view.host.querySelector(`[data-testid="settings-mobile-back"]`));
      assert.equal(view.host.querySelector("aside.pref-side"), null);
    } finally {
      await view.stop();
    }
  }
  location.hash = "";
});

void test("pairing section has a title, a visible field label and a compact button", async () => {
  location.hash = "#settings?section=pairing";
  const view = await mountComponent("page.settings", ADMIN_OPS);
  try {
    const section = sectionByTitle(view.host, "Подключение CLI / MCP");
    assert.equal(section.querySelector("h2")?.textContent.trim(), "Подключение CLI / MCP");
    assert.equal(section.querySelector("label")?.textContent.trim(), "Код подключения из терминала");
    const buttons = [...section.querySelectorAll("button")].map((b) => b.textContent.trim());
    assert.deepEqual(buttons, ["Подтвердить"]);
    assert.ok(section.querySelector("input")?.getAttribute("aria-describedby") === null);
  } finally {
    location.hash = "";
    await view.stop();
  }
});

void test("language hints are plain text and save/cancel appear only for a dirty field", async () => {
  location.hash = "#settings?tab=admin";
  const view = await mountComponent("page.settings", ADMIN_OPS);
  try {
    const lang = sectionByTitle(view.host, "Языки");
    const forms = [...lang.querySelectorAll("form")];
    assert.equal(forms.length, 2);
    for (const form of forms) {
      assert.equal(form.querySelector(".ui-badge"), null);
      assert.equal(form.querySelector("p[id]")?.tagName, "P");
      assert.equal(form.querySelectorAll("button").length, 0);
    }
    const first = forms[0];
    assert.ok(first);
    const input = first.querySelector("input");
    assert.ok(input instanceof HTMLInputElement);
    input.focus();
    await SharedReact.act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "ru");
      input.dispatchEvent(new Event("keyup", { bubbles: true }));
    });
    const buttons = [...first.querySelectorAll("button")];
    assert.deepEqual(
      buttons.map((b) => b.textContent.trim()),
      ["Сохранить", "Отменить"],
    );
    assert.equal(buttons[0]?.parentElement, buttons[1]?.parentElement);
    assert.equal(forms[1]?.querySelectorAll("button").length, 0);
  } finally {
    location.hash = "";
    await view.stop();
  }
});

void test("settings loads only needed section operations and caches across tab switches", async () => {
  const calls: string[] = [];
  location.hash = "#settings?section=plugins";
  const view = await mountComponent("page.settings", ADMIN_OPS, "ru", calls);
  try {
    assert.deepEqual(calls, ["marketplace.list"]);
    const navigate = async (hash: string) => {
      await SharedReact.act(async () => {
        location.hash = hash;
        window.dispatchEvent(new Event("hashchange"));
        await new Promise((r) => setTimeout(r, 15));
      });
    };
    await navigate("#settings?section=navigation");
    await navigate("#settings?section=plugins");
    await navigate("#settings?section=catalogs");
    assert.deepEqual(calls, ["marketplace.list"]);
    await navigate("#settings?section=space");
    assert.deepEqual(calls, ["marketplace.list", "workspace.current", "template.state"]);
  } finally {
    location.hash = "";
    await view.stop();
  }
});

void test("navigation settings respects nav.anyOperation visibility rules", async () => {
  location.hash = "#settings?section=navigation";
  const withoutEvents = await mountComponent("page.settings", ADMIN_OPS);
  try {
    assert.equal(withoutEvents.host.textContent.includes("События"), false);
  } finally {
    await withoutEvents.stop();
  }
  const withEvents = await mountComponent("page.settings", [...ADMIN_OPS, op("events.list", "events")]);
  try {
    assert.equal(withEvents.host.textContent.includes("События"), true);
  } finally {
    location.hash = "";
    await withEvents.stop();
  }
});
