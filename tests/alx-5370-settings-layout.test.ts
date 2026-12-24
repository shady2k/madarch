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
import DisclosurePlugin from "../plugins/ui/disclosure/src/browser.tsx";
import FormPlugin from "../plugins/ui/form/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";
import CollectionViewPlugin from "../plugins/ui/collection-view/src/browser.tsx";
import TablePlugin from "../plugins/ui/table/src/browser.tsx";
import SkeletonPlugin from "../plugins/ui/skeleton/src/browser.tsx";
import TabsPlugin from "../plugins/ui/tabs/src/browser.tsx";
import TextareaPlugin from "../plugins/ui/textarea/src/browser.tsx";
import SettingsView from "../plugins/page/settings/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { createRoot } = __modules["react-dom/client"] as {
  readonly createRoot: (el: Element) => { render(node: unknown): void; unmount(): void };
};

const op = (name: string, owner: string): OperationDescriptor => ({ name, owner, description: name });
const OPS = [
  op("workspace.current", "workspace"),
  op("workspace.update-settings", "workspace"),
  op("template.state", "product-management"),
  op("marketplace.list", "marketplace"),
  op("pairing.approve", "auth"),
];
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
  "ui.collection-view": CollectionViewPlugin,
  "ui.disclosure": DisclosurePlugin,
  "ui.field-label": FormPlugin,
  "ui.form": FormPlugin,
  "ui.input": InputPlugin,
  "ui.page-header": PageHeaderPlugin,
  "ui.skeleton": SkeletonPlugin,
  "ui.table": TablePlugin,
  "ui.tabs": TabsPlugin,
  "ui.textarea": TextareaPlugin,
  "page.settings": SettingsView,
});

function makeI18n(): Localization {
  return {
    language: () => "ru",
    languages: () => ["ru", "en"],
    select: () => undefined,
    subscribe: () => () => undefined,
    translate: (_ns, dicts, key, vals) =>
      (dicts.ru?.[key] ?? dicts.en?.[key] ?? key).replace(/{{\s*([\w-]+)\s*}}/g, (m, k: string) =>
        vals && Object.hasOwn(vals, k) ? String(vals[k]) : m,
      ),
  };
}

async function mountAdmin() {
  installLocalization(makeI18n());
  const react = { slot: "component", version: "1.0.0", framework: "react" } as const;
  const slots = loadSlots(
    WIDGETS.map(([componentId, render], i) => ({ ...react, url: `/c${String(i)}.js`, componentId, render })),
  );
  const invoke = (name: string) => Promise.resolve(DATA[name] ?? {});
  const extra = { route: ["settings"], pages: [], reload: () => undefined };
  const ctx = buildRootContext(
    slots,
    "page.settings",
    { operations: OPS, signal: new AbortController().signal },
    invoke,
    extra,
  );
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await SharedReact.act(async () => {
    root.render(
      SharedReact.createElement(
        UiRuntimeContext.Provider,
        { value: ctx },
        SharedReact.createElement(slots.component("page.settings"), { context: ctx }),
      ),
    );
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

void test("admin settings render in one ordered column", async () => {
  location.hash = "#settings?tab=admin";
  const view = await mountAdmin();
  try {
    const panel = view.host.querySelector<HTMLElement>('[role="tabpanel"]');
    assert.ok(panel);
    assert.ok(!panel.className.includes("grid-cols") && !panel.querySelector(".contents"));
    const headings = [...view.host.querySelectorAll("h2")].map((h) => h.textContent.trim());
    assert.deepEqual(headings, [
      "Пространство",
      "Языки",
      "Подключение CLI / MCP",
      "Плагины сущностей",
      "Каталоги плагинов",
    ]);
  } finally {
    location.hash = "";
    await view.stop();
  }
});

void test("pairing section has a title, a visible field label and a compact button", async () => {
  location.hash = "#settings?tab=admin";
  const view = await mountAdmin();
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
  const view = await mountAdmin();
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
