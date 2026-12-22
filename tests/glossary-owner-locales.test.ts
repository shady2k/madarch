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
import ChoiceMenuPlugin from "../plugins/ui/choice-menu/src/browser.tsx";
import DefinitionListPlugin from "../plugins/ui/definition-list/src/browser.tsx";
import FormPlugin from "../plugins/ui/form/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";
import SheetPlugin from "../plugins/ui/sheet/src/browser.tsx";
import SkeletonPlugin from "../plugins/ui/skeleton/src/browser.tsx";
import TextareaPlugin from "../plugins/ui/textarea/src/browser.tsx";
import { PRODUCT_MANAGEMENT_PRESET } from "../plugins/preset/product-management/src/index.ts";
import GlossaryView from "../plugins/view/glossary/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { createRoot } = __modules["react-dom/client"] as {
  readonly createRoot: (el: Element) => { render(node: unknown): void; unmount(): void };
};
const TERMS = [{ id: "t1", identifier: "T-1", name: "Kernel", definition: "Minimal core", status: "active" }];
const WIDGETS = Object.entries({
  "ui.alert": AlertPlugin,
  "ui.badge": BadgePlugin,
  "ui.button": ButtonPlugin,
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
    translate: (_ns, dicts, key) => dicts[lang]?.[key] ?? dicts.en?.[key] ?? key,
  };
}

const flush = () => SharedReact.act(async () => void (await new Promise((r) => setTimeout(r, 0))));

function makeTestEnv(operations: readonly OperationDescriptor[]) {
  const react = { slot: "component", version: "1.0.0", framework: "react" } as const;
  const slots = loadSlots(
    WIDGETS.map(([componentId, render], i) => ({ ...react, url: `/gl${String(i)}.js`, componentId, render })),
  );
  const invoke = (name: string) => {
    if (name === "glossary-term.list") return Promise.resolve({ items: TERMS, total: TERMS.length });
    if (name === "glossary-term.schema")
      return Promise.resolve({ fields: ["identifier", "name", "definition"], relations: { out: ["defines"] } });
    return Promise.resolve({ outgoing: [], incoming: [] });
  };
  const extra = { route: ["glossary"], pages: [], reload: () => undefined };
  const ctx = {
    ...buildRootContext(slots, "view.glossary", { operations, signal: new AbortController().signal }, invoke, extra),
    props: { glossary: PRODUCT_MANAGEMENT_PRESET.views.glossary },
  };
  return { slots, ctx };
}

async function mountGlossary(lang: "ru" | "en", operations: readonly OperationDescriptor[]) {
  installLocalization(makeI18n(lang));
  const { slots, ctx } = makeTestEnv(operations);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await SharedReact.act(async () => {
    root.render(
      SharedReact.createElement(
        UiRuntimeContext.Provider,
        { value: ctx },
        SharedReact.createElement(slots.component("view.glossary"), {
          glossary: PRODUCT_MANAGEMENT_PRESET.views.glossary,
        }),
      ),
    );
    await new Promise((r) => setTimeout(r, 10));
  });
  return {
    host,
    stop: async () => {
      await SharedReact.act(() => {
        root.unmount();
      });
      host.remove();
      installLocalization(undefined);
    },
  };
}

async function openAboutPanel(host: Element): Promise<Element> {
  const trigger = host.querySelector("[data-testid=glossary-view-menu]");
  assert.ok(trigger instanceof HTMLElement);
  trigger.focus();
  await SharedReact.act(async () => {
    trigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }));
    await flush();
  });
  const option = document.body.querySelector("[data-testid=glossary-view-menu-__about__]");
  assert.ok(option instanceof HTMLElement);
  await SharedReact.act(async () => {
    option.click();
    await flush();
  });
  const panel = document.body.querySelector("[data-testid=about-view-panel]");
  assert.ok(panel);
  return panel;
}

void test("glossary About View and About type prefer owner collection.locales field labels and fall back cleanly", async () => {
  const ownerOps: readonly OperationDescriptor[] = [
    {
      name: "glossary-term.list",
      owner: "glossary-term",
      description: "glossary-term.list",
      collection: {
        space: "Entities",
        label: "Glossary",
        columns: ["name"],
        locales: {
          en: { "field-identifier": "Identifier", "field-name": "Owner Term", "field-definition": "Definition" },
          ru: { "field-identifier": "Идентификатор", "field-name": "Имя владельца", "field-definition": "Определение" },
        },
      },
    },
    { name: "glossary-term.schema", owner: "glossary-term", description: "glossary-term.schema" },
  ];
  const view = await mountGlossary("ru", ownerOps);
  try {
    const panel = await openAboutPanel(view.host);
    assert.match(panel.textContent, /Идентификатор, Имя владельца, Определение/);
    assert.doesNotMatch(panel.textContent, /Ключ, Термин/);
    const aboutType = panel.querySelector("[data-testid=about-view-about-type]");
    assert.ok(aboutType instanceof HTMLElement);
    await SharedReact.act(async () => {
      aboutType.click();
      await flush();
    });
    assert.match(view.host.textContent, /Идентификатор/);
    assert.match(view.host.textContent, /Имя владельца/);
    assert.match(view.host.textContent, /Определение/);
    assert.doesNotMatch(view.host.textContent, /field-identifier|field-name|field-definition/);
  } finally {
    await view.stop();
  }
});
