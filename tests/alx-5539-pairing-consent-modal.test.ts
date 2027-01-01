import { z } from "zod";
import { defineOperation } from "../packages/contracts/operations/src/index.ts";
import { graphValue, type GraphValue } from "../packages/contracts/graph/src/index.ts";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "bun:test";
import { installLocalization, type Localization } from "../packages/contracts/i18n/src/index.ts";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import { __modules } from "../plugins/interface/web/src/platform-runtime.ts";
import { UiRuntimeContext } from "../plugins/interface/web/src/react-registry.tsx";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import { buildRootContext } from "../plugins/interface/web/src/workspace-node-hooks.ts";
import LivePairing from "../plugins/page/settings/src/pairing-live.tsx";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import CardPlugin from "../plugins/ui/card/src/browser.tsx";
import DefinitionListPlugin from "../plugins/ui/definition-list/src/browser.tsx";
import DialogPlugin from "../plugins/ui/dialog/src/browser.tsx";
import FormPlugin from "../plugins/ui/form/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { createRoot } = __modules["react-dom/client"] as Pick<typeof import("react-dom/client"), "createRoot">;
const current = defineOperation<GraphValue, GraphValue>("workspace.current", (raw) => graphValue.parse(raw));
const pending = defineOperation<GraphValue, null>("auth.pairing.pending", (raw) => z.null().parse(raw));
const op = (name: string): OperationDescriptor => ({ name, owner: name.split(".")[0] ?? name, description: name });
const OPS = [op(current.name), op(pending.name), op("auth.pairing.approve"), op("auth.pairing.reject")];
const WIDGETS = Object.entries({
  "ui.badge": BadgePlugin,
  "ui.button": ButtonPlugin,
  "ui.card": CardPlugin,
  "ui.definition-list": DefinitionListPlugin,
  "ui.dialog": DialogPlugin,
  "ui.field-label": FormPlugin,
  "ui.form": FormPlugin,
  "ui.form-actions": FormPlugin,
  "ui.form-field": FormPlugin,
  "ui.form-layout": FormPlugin,
  "ui.icon": IconPlugin,
  "ui.input": InputPlugin,
  "ui.page-header": PageHeaderPlugin,
});
const REQUEST = {
  code: "ABCD-2345",
  adapter: "cli",
  expiresAt: new Date(Date.now() + 300_000).toISOString(),
  name: "Test CLI",
  actions: ["read", "create"],
  types: ["task", "adr"],
};
type Invocation = readonly [string, GraphValue | undefined];
type RequestListener = (payload: typeof REQUEST) => void;
function makeI18n(): Localization {
  return {
    language: () => "ru",
    languages: () => ["ru", "en"],
    select: () => undefined,
    subscribe: () => () => undefined,
    translate: (_ns, dicts, key, vals) =>
      (dicts.ru?.[key] ?? dicts.en?.[key] ?? key).replace(/{{\s*([\w-]+)\s*}}/g, (m: string, k: string) =>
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
function liveContext(invoked: Invocation[], onRequest: (listener: RequestListener) => void) {
  const react = { slot: "component", version: "1.0.0", framework: "react" } as const;
  const slots = loadSlots(
    WIDGETS.map(([componentId, render], i) => ({ ...react, componentId, url: `/ui/${String(i)}.js`, render })),
  );
  const invoke: UiComponentContext["invoke"] = (name, input) => {
    invoked.push([name, graphValue.optional().parse(input)]);
    if (name === current.name) return Promise.resolve({ workspace: { name: "Проверка" } });
    if (name === pending.name) return Promise.resolve(null);
    return Promise.resolve({});
  };
  const base = buildRootContext(
    slots,
    "page.settings.pairing-consent",
    { operations: OPS, signal: new AbortController().signal },
    invoke,
    { route: ["settings"], pages: [], reload: () => undefined },
  );
  return {
    ...base,
    subscribeEvent: (topic: string, _version: string, fn: RequestListener) => {
      if (topic === "auth.pairing.requested") onRequest(fn);
      return () => {};
    },
  };
}
async function mountLive() {
  installLocalization(makeI18n());
  let request: RequestListener | undefined;
  const invoked: Invocation[] = [];
  const ctx = liveContext(invoked, (listener) => {
    request = listener;
  });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await SharedReact.act(() => {
    root.render(
      SharedReact.createElement(
        UiRuntimeContext.Provider,
        { value: ctx },
        SharedReact.createElement(LivePairing, { context: ctx }),
      ),
    );
  });
  await flush();
  return {
    invoked,
    open: async (payload = REQUEST) => {
      await SharedReact.act(async () => {
        request?.(payload);
        await Promise.resolve();
      });
      await flush();
    },
    dispose: async () => {
      await SharedReact.act(() => {
        root.unmount();
      });
      host.remove();
      document.body.replaceChildren();
      installLocalization(undefined);
    },
  };
}
function query(root: ParentNode, selector: string): Element {
  const element = root.querySelector(selector);
  assert.ok(element, selector);
  return element;
}
function content(element: Element): string {
  return (element.textContent as string | null)?.trim() ?? "";
}
function assertConsentHeader(dialog: Element) {
  assert.equal(dialog.querySelector('[data-slot="dialog-header"]'), null);
  assert.equal(content(query(dialog, '[data-testid="pairing-consent-channel"]')), "CLI");
  assert.equal(query(dialog, '[data-testid="pairing-consent-channel"]').getAttribute("data-variant"), "code");
  assert.equal(query(dialog, '[data-testid="pairing-consent-timer"]').getAttribute("data-variant"), "attention");
  assert.equal(content(query(dialog, '[data-testid="pairing-consent-code"]')), "ABCD-2345");
  assert.match(content(query(dialog, '[data-testid="pairing-time-left"]')), /^Осталось 5:00$/);
  assert.equal(content(query(dialog, "h1")), "Запрос доступа");
  const text = content(dialog);
  assert.match(text, /Проверка · клиент запрашивает доступ/);
  assert.equal((query(dialog, '[data-testid="pairing-name-input"]') as HTMLInputElement).value, "Test CLI");
  assert.match(text, /Название клиента в журнале/);
  assert.match(text, /Под этим именем клиент появится в журнале/);
}
function rowAt(rows: readonly HTMLElement[], index: number): HTMLElement {
  const row = rows[index];
  assert.ok(row);
  return row;
}
function assertConsentSummary(dialog: Element) {
  const rows = [...dialog.querySelectorAll<HTMLElement>('[data-testid="pairing-summary"] > div')];
  assert.deepEqual(
    rows.map((row) => content(query(row, "dt"))),
    ["Пространство", "Команда", "Источник", "Действия", "Типы записей", "Срок действия"],
  );
  assert.equal(content(query(rowAt(rows, 0), "dd")), "Проверка");
  assert.match(content(query(rowAt(rows, 1), "dd")), /madarch connect --api-url/);
  assert.deepEqual(
    [...rowAt(rows, 3).querySelectorAll(".ui-badge")].map((badge) => content(badge)),
    ["Чтение", "Создание"],
  );
  assert.equal(content(query(rowAt(rows, 4), "dd")), "task, adr");
  assert.equal(content(query(rowAt(rows, 5), "dd")), "30 дней");
}
function assertConsentActions(dialog: Element): HTMLButtonElement {
  const actions = query(dialog, ".ui-form-actions");
  assert.deepEqual(
    [...actions.querySelectorAll("button")].map((button) => content(button)),
    ["Разрешить доступ", "Отклонить"],
  );
  const submit = query(actions, 'button[type="submit"]');
  assert.equal(content(submit), "Разрешить доступ");
  return submit as HTMLButtonElement;
}
test("pairing modal follows Doop consent layout and prefills name and expiry", async () => {
  const view = await mountLive();
  try {
    await view.open();
    const dialog = query(document, '[role="dialog"]');
    assertConsentHeader(dialog);
    assertConsentSummary(dialog);
    const submit = assertConsentActions(dialog);
    await SharedReact.act(async () => {
      submit.click();
      await Promise.resolve();
    });
    await flush();
    assert.deepEqual(view.invoked.at(-1), ["auth.pairing.approve", { code: "ABCD-2345", name: "Test CLI" }]);
  } finally {
    await view.dispose();
  }
});
test("pairing modal reject sends the pairing code", async () => {
  const view = await mountLive();
  try {
    await view.open();
    const reject = [...document.querySelectorAll<HTMLButtonElement>(".ui-form-actions button")].find(
      (button) => content(button) === "Отклонить",
    );
    assert.ok(reject);
    await SharedReact.act(async () => {
      reject.click();
      await Promise.resolve();
    });
    await flush();
    assert.deepEqual(view.invoked.at(-1), ["auth.pairing.reject", { code: "ABCD-2345" }]);
  } finally {
    await view.dispose();
  }
});
test("pairing modal names full access instead of listing every type", async () => {
  const view = await mountLive();
  await view.open({ ...REQUEST, types: ["*"] });
  const rows = [...document.querySelectorAll<HTMLElement>('[data-testid="pairing-summary"] > div')];
  assert.equal(content(query(rowAt(rows, 4), "dd")), "Все доступные");
  await view.dispose();
});
