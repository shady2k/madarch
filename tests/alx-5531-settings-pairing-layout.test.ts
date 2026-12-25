import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { installLocalization, type Localization } from "../packages/contracts/i18n/src/index.ts";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import { __modules } from "../plugins/interface/web/src/platform-runtime.ts";
import { UiRuntimeContext } from "../plugins/interface/web/src/react-registry.tsx";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import { buildRootContext } from "../plugins/interface/web/src/workspace-node-hooks.ts";
import AlertPlugin from "../plugins/ui/alert/src/browser.tsx";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import CardPlugin from "../plugins/ui/card/src/browser.tsx";
import CollectionViewPlugin from "../plugins/ui/collection-view/src/browser.tsx";
import DisclosurePlugin from "../plugins/ui/disclosure/src/browser.tsx";
import FilterBarPlugin from "../plugins/ui/filter-bar/src/browser.tsx";
import FormPlugin from "../plugins/ui/form/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";
import PluginDirectoryPlugin from "../plugins/ui/plugin-directory/src/browser.tsx";
import PluginSwitchPlugin from "../plugins/ui/plugin-switch/src/browser.tsx";
import SkeletonPlugin from "../plugins/ui/skeleton/src/browser.tsx";
import TablePlugin from "../plugins/ui/table/src/browser.tsx";
import TextareaPlugin from "../plugins/ui/textarea/src/browser.tsx";
import SettingsView from "../plugins/page/settings/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { createRoot } = __modules["react-dom/client"] as {
  readonly createRoot: (el: Element) => { render(node: unknown): void; unmount(): void };
};

const op = (name: string, owner: string): OperationDescriptor => ({ name, owner, description: name });
const ADMIN_OPS: readonly OperationDescriptor[] = [
  op("workspace.current", "workspace"),
  op("workspace.update-settings", "workspace"),
  op("workspace.navigation", "workspace"),
  op("template.state", "product-management"),
  op("marketplace.list", "marketplace"),
  op("pairing.approve", "auth"),
  op("graph.counts", "graph"),
];

const DATA: Readonly<Record<string, unknown>> = {
  "workspace.current": {
    workspace: {
      id: "madarch",
      name: "madarch",
      template: "product-management",
      contentLanguage: "en",
      translationLanguages: ["en"],
      plugins: [],
    },
  },
  "template.state": { applied: false, state: null, preset: { id: "product-management", title: "Product management" } },
  "marketplace.list": { sources: [] },
  "graph.counts": {},
};

const WIDGETS = Object.entries({
  "ui.alert": AlertPlugin,
  "ui.badge": BadgePlugin,
  "ui.button": ButtonPlugin,
  "ui.card": CardPlugin,
  "ui.collection-view": CollectionViewPlugin,
  "ui.disclosure": DisclosurePlugin,
  "ui.field-label": FormPlugin,
  "ui.form-actions": FormPlugin,
  "ui.form-layout": FormPlugin,
  "ui.form-field": FormPlugin,
  "ui.filter-bar": FilterBarPlugin,
  "ui.form": FormPlugin,
  "ui.icon": IconPlugin,
  "ui.input": InputPlugin,
  "ui.page-header": PageHeaderPlugin,
  "ui.plugin-directory": PluginDirectoryPlugin,
  "ui.plugin-switch": PluginSwitchPlugin,
  "ui.skeleton": SkeletonPlugin,
  "ui.table": TablePlugin,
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

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await SharedReact.act(async () => {
      await Promise.resolve();
    });
  }
}

async function mountSettings(onTitle: (key: string, title: string) => void) {
  installLocalization(makeI18n());
  const react = { slot: "component", version: "1.0.0", framework: "react" } as const;
  const slots = loadSlots(
    WIDGETS.map(([id, render], i) => ({ ...react, url: `/c${String(i)}.js`, componentId: id, render })),
  );
  const invoke = (name: string) => Promise.resolve(DATA[name] ?? {});
  const ctx = buildRootContext(
    slots,
    "page.settings",
    { operations: ADMIN_OPS, signal: new AbortController().signal },
    invoke,
    { route: ["settings"], pages: [], reload: () => undefined, setPageTitle: onTitle },
  );
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const view = SharedReact.createElement(
    UiRuntimeContext.Provider,
    { value: ctx },
    SharedReact.createElement(slots.component("page.settings"), { context: ctx }),
  );
  await SharedReact.act(() => {
    root.render(view);
  });
  await flush();
  return {
    host,
    text: () => host.textContent,
    dispose: async () => {
      await SharedReact.act(() => {
        root.unmount();
      });
      host.remove();
      installLocalization(undefined);
    },
  };
}

function assertPairingHeader(host: HTMLElement): HTMLElement {
  const headings = [...host.querySelectorAll("h1")].map((el) => el.textContent.trim());
  assert.deepEqual(headings, ["Подключение"]);
  const section = host.querySelector<HTMLElement>('[data-settings-section="pairing"]');
  assert.ok(section);
  const labelledBy = section.getAttribute("aria-labelledby");
  assert.ok(labelledBy);
  const heading = host.querySelector<HTMLElement>(`[id="${labelledBy}"]`);
  assert.ok(heading);
  assert.equal(heading.tagName, "H1");
  assert.equal(heading.textContent, "Подключение");
  assert.ok(host.querySelector('[data-testid="settings-mobile-back"]'));
  return section;
}

function assertPairingSteps(host: HTMLElement): HTMLElement {
  const steps = [...host.querySelectorAll<HTMLElement>("[data-pairing-step]")];
  assert.deepEqual(
    steps.map((step) => step.getAttribute("data-pairing-step")),
    ["01", "02", "03"],
  );
  for (const step of steps) {
    assert.ok(step.className.includes("border-b") && step.className.includes("border-line"));
  }
  const first = steps[0];
  assert.ok(first);
  return first;
}

function setupRow(first: HTMLElement, label: string): HTMLElement {
  const found = [...first.querySelectorAll("span")].find((el) => el.textContent.trim() === label);
  assert.ok(found);
  const row = found.parentElement;
  assert.ok(row);
  assert.ok(row.className.includes("min-[561px]:grid-cols-[minmax(128px,26%)_minmax(0,1fr)]"));
  return row;
}

function assertPairingSetup(section: HTMLElement, first: HTMLElement): void {
  const channelRow = setupRow(first, "Способ подключения");
  assert.ok(channelRow.textContent.includes("CLI"));
  const addressRow = setupRow(first, "Адрес пространства");
  assert.ok(addressRow.querySelector('[data-testid="pairing-origin"]'));
  assert.ok(addressRow.querySelector('[data-testid^="pairing-command-"]'));
  const layout = section.querySelector<HTMLElement>(".ui-form-layout");
  assert.ok(layout);
  assert.ok(layout.className.includes("min-[561px]:!grid-cols-[minmax(0,1fr)_auto]"));
  const field = layout.querySelector<HTMLElement>(".ui-form-field");
  const actions = layout.querySelector<HTMLElement>(".ui-form-actions");
  assert.ok(field && actions);
  assert.equal(field.parentElement, layout);
  assert.equal(actions.parentElement, layout);
  assert.ok(actions.className.includes("min-[561px]:pt-6"));
  const submit = actions.querySelector<HTMLButtonElement>('button[type="submit"]');
  assert.ok(submit);
  assert.equal(submit.textContent.trim(), "Проверить код");
  assert.ok(submit.className.includes("!h-[var(--control-page)]"));
}

void test("pairing settings omit the common heading, promote the section title, and align controls to the mockup", async () => {
  location.hash = "#settings?section=pairing";
  const titles: Array<readonly [string, string]> = [];
  const view = await mountSettings((key, title) => {
    titles.push([key, title]);
  });
  try {
    assert.deepEqual(titles.at(-1), ["#settings", "Настройки · Подключение"]);
    const section = assertPairingHeader(view.host);
    const firstStep = assertPairingSteps(view.host);
    assertPairingSetup(section, firstStep);
    assert.ok(view.text().includes("Подключённые клиенты"));
  } finally {
    await view.dispose();
  }
});
