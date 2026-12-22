import "../plugins/renderer/mermaid/src/dom-init.ts";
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
import ChoiceMenuPlugin from "../plugins/ui/choice-menu/src/browser.tsx";
import DefinitionListPlugin from "../plugins/ui/definition-list/src/browser.tsx";
import FormPlugin from "../plugins/ui/form/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";
import SheetPlugin from "../plugins/ui/sheet/src/browser.tsx";
import SkeletonPlugin from "../plugins/ui/skeleton/src/browser.tsx";
import TextareaPlugin from "../plugins/ui/textarea/src/browser.tsx";
import GlossaryView from "../plugins/view/glossary/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { createRoot } = __modules["react-dom/client"] as {
  readonly createRoot: (el: Element) => { render(node: unknown): void; unmount(): void };
};
const OPS: readonly OperationDescriptor[] = [
  { name: "glossary-term.list", owner: "glossary-term", description: "glossary-term.list" },
  { name: "glossary-term.schema", owner: "glossary-term", description: "glossary-term.schema" },
  { name: "glossary-term.get", owner: "glossary-term", description: "glossary-term.get" },
];
const TERMS = [
  { id: "t1", identifier: "T-1", name: "Kernel", definition: "Minimal core", status: "active" },
  { id: "t2", identifier: "T-2", name: "Legacy Core", definition: "Old core", status: "deprecated" },
  { id: "t3", identifier: "T-3", name: "Plugin", definition: "Capability unit", status: "active" },
];
const WIDGETS = Object.entries({
  "ui.alert": AlertPlugin,
  "ui.badge": BadgePlugin,
  "ui.button": ButtonPlugin,
  "ui.card": CardPlugin,
  "ui.choice-menu": ChoiceMenuPlugin,
  "ui.definition-list": DefinitionListPlugin,
  "ui.field-label": FormPlugin,
  "ui.form": FormPlugin,
  "ui.icon": IconPlugin,
  "ui.input": InputPlugin,
  "ui.page-header": PageHeaderPlugin,
  "ui.sheet": SheetPlugin,
  "ui.skeleton": SkeletonPlugin,
  "ui.textarea": TextareaPlugin,
  "view.glossary": GlossaryView,
});

function makeI18n(lang: "ru" | "en"): Localization {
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
const flush = () => SharedReact.act(() => new Promise<void>((r) => setTimeout(r, 0)));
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
const btnByText = (root: ParentNode, label: string) =>
  [...root.querySelectorAll("button")].find((b) => b.textContent.trim() === label);
const setSearch = async (host: Element, value: string) => {
  const input = host.querySelector<HTMLInputElement>("input[type=search]");
  assert.ok(input);
  await SharedReact.act(async () => {
    input.value = value;
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    await flush();
  });
};
async function openAboutMenu(trigger: Element | null): Promise<Element> {
  assert.ok(trigger instanceof HTMLElement);
  trigger.focus();
  await SharedReact.act(async () => {
    trigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }));
    await flush();
  });
  await click(document.body.querySelector("[data-testid=glossary-view-menu-__about__]"));
  const panel = document.body.querySelector("[data-testid=about-view-panel]");
  assert.ok(panel);
  return panel;
}
const wrappedInput = (wp: Parameters<typeof InputPlugin>[0]) => {
  const { onChange, ...rest } = (wp.props ?? {}) as Record<string, unknown>;
  return InputPlugin({ ...wp, props: { ...rest, onInput: onChange } as never });
};
const makeSlots = () => {
  const react = { slot: "component", version: "1.0.0", framework: "react" } as const;
  return loadSlots(
    WIDGETS.map(([id, r], i) => ({
      ...react,
      url: `/g${String(i)}.js`,
      componentId: id,
      render: id === "ui.input" ? wrappedInput : r,
    })),
  );
};
async function mountAt(hash: string, lang: "ru" | "en", items: readonly unknown[] = TERMS, total = items.length) {
  history.replaceState(null, "", hash);
  installLocalization(makeI18n(lang));
  const slots = makeSlots();
  const invoke = (name: string) => {
    if (name === "glossary-term.list") return Promise.resolve({ items, total });
    if (name === "glossary-term.schema")
      return Promise.resolve({ fields: ["identifier", "name"], relations: { out: ["defines"] } });
    return Promise.resolve({ outgoing: [], incoming: [] });
  };
  const extra = { route: ["glossary"], pages: [], reload: () => undefined };
  const ctx = buildRootContext(
    slots,
    "view.glossary",
    { operations: OPS, signal: new AbortController().signal },
    invoke,
    extra,
  );
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await SharedReact.act(async () => {
    const view = SharedReact.createElement(slots.component("view.glossary"), { context: ctx });
    root.render(SharedReact.createElement(UiRuntimeContext.Provider, { value: ctx }, view));
    await new Promise((r) => setTimeout(r, 10));
  });
  const stop = async () => {
    await SharedReact.act(() => {
      root.unmount();
    });
    host.remove();
    history.replaceState(null, "", "#glossary");
    installLocalization(undefined);
  };
  return { host, stop };
}

void test("glossary About View opens from view menu without changing URL, switches to About type, and restores focus on Escape", async () => {
  const view = await mountAt("#glossary", "ru");
  try {
    const trigger = view.host.querySelector("[data-testid=glossary-view-menu]");
    const panel = await openAboutMenu(trigger);
    assert.equal(location.hash, "#glossary");
    assert.ok(panel.closest(".sheet-drawer")?.classList.contains("sheet-overlay-subtle"));
    assert.equal(panel.querySelector("[data-testid=about-view-count]")?.textContent, "3 из 3");
    assert.match(panel.querySelector("[data-testid=about-view-reason]")?.textContent ?? "", /Вид по умолчанию/);
    assert.match(panel.textContent, /Глоссарий/);
    await pressKey(document.body.querySelector(".sheet-drawer") ?? document, "Escape");
    await waitForFocus(trigger, "Escape restores focus to glossary view menu trigger");
    const panel2 = await openAboutMenu(trigger);
    await click(panel2.querySelector("[data-testid=about-view-about-type]"));
    assert.equal(document.body.querySelector("[data-testid=about-view-panel]"), null);
    assert.match(view.host.textContent, /Допустимые связи/);
  } finally {
    await view.stop();
  }
});

void test("glossary view, query, and status filter persist in URL across board switch and About type toggle", async () => {
  const view = await mountAt("#glossary", "ru");
  try {
    await setSearch(view.host, "Core");
    assert.match(location.hash, /q=Core/);
    await click(btnByText(view.host, "Фильтры"));
    await click(btnByText(view.host, "Активен"));
    assert.match(location.hash, /q=Core.*facet\.status=active|facet\.status=active.*q=Core/);
    const panel = await openAboutMenu(view.host.querySelector("[data-testid=glossary-view-menu]"));
    assert.equal(panel.querySelector("[data-testid=about-view-count]")?.textContent, "1 из 3");
    await click(panel.querySelector("[data-testid=about-view-switch-board]"));
    assert.match(location.hash, /view=board/);
    assert.match(location.hash, /q=Core/);
    assert.match(location.hash, /facet\.status=active/);
    await click(panel.querySelector("[data-testid=about-view-about-type]"));
    await click(btnByText(view.host, "Записи"));
    assert.equal(view.host.querySelector<HTMLInputElement>("input[type=search]")?.value, "Core");
    assert.ok(view.host.textContent.includes("Kernel"));
    assert.equal(view.host.textContent.includes("Legacy Core"), false);
  } finally {
    await view.stop();
  }
});

void test("glossary restores URL state on remount, resets filters from About View, and syncs on hashchange", async () => {
  const view = await mountAt("#glossary?view=board&q=Core&facet.status=deprecated", "en");
  try {
    assert.equal(view.host.querySelector<HTMLInputElement>("input[type=search]")?.value, "Core");
    assert.ok(view.host.textContent.includes("Legacy Core"));
    assert.equal(view.host.textContent.includes("Kernel"), false);
    const panel = await openAboutMenu(view.host.querySelector("[data-testid=glossary-view-menu]"));
    assert.equal(panel.querySelector("[data-testid=about-view-count]")?.textContent, "1 of 3");
    await click(panel.querySelector("[data-testid=about-view-reset-filters]"));
    assert.equal(location.hash, "#glossary?view=board");
    await SharedReact.act(async () => {
      history.replaceState(null, "", "#glossary?view=list&q=Plugin");
      window.dispatchEvent(new HashChangeEvent("hashchange"));
      await flush();
    });
    assert.equal(view.host.querySelector<HTMLInputElement>("input[type=search]")?.value, "Plugin");
    assert.ok(view.host.textContent.includes("Plugin"));
  } finally {
    await view.stop();
  }
});

void test("glossary empty workspace renders empty state and About View shows 0 of 0", async () => {
  const view = await mountAt("#glossary", "en", [], 0);
  try {
    assert.match(view.host.textContent, /No glossary terms match the current filter/);
    const panel = await openAboutMenu(view.host.querySelector("[data-testid=glossary-view-menu]"));
    assert.equal(panel.querySelector("[data-testid=about-view-count]")?.textContent, "0 of 0");
    await pressKey(document.body.querySelector(".sheet-drawer") ?? document, "Escape");
  } finally {
    await view.stop();
  }
});
