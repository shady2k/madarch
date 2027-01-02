import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import { reactInputProps } from "../test-support/react-input-props.ts";
import PageLoadingPlugin from "../plugins/ui/page-loading/src/browser.tsx";
import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { installLocalization, type Localization } from "../packages/contracts/i18n/src/index.ts";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import { invoke as webInvoke } from "../plugins/interface/web/src/operations-client.ts";
import { __modules } from "../plugins/interface/web/src/platform-runtime.ts";
import { UiRuntimeContext } from "../plugins/interface/web/src/react-registry.tsx";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import { buildRootContext } from "../plugins/interface/web/src/workspace-node-hooks.ts";
import AlertPlugin from "../plugins/ui/alert/src/browser.tsx";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import CardPlugin from "../plugins/ui/card/src/browser.tsx";
import CollectionViewPlugin from "../plugins/ui/collection-view/src/browser.tsx";
import DefinitionListPlugin from "../plugins/ui/definition-list/src/browser.tsx";
import DisclosurePlugin from "../plugins/ui/disclosure/src/browser.tsx";
import FilterBarPlugin from "../plugins/ui/filter-bar/src/browser.tsx";
import FormPlugin from "../plugins/ui/form/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";
import PluginDirectoryPlugin from "../plugins/ui/plugin-directory/src/browser.tsx";
import PluginSwitchPlugin from "../plugins/ui/plugin-switch/src/browser.tsx";
import StackPlugin from "../plugins/ui/stack/src/browser.tsx";
import TablePlugin from "../plugins/ui/table/src/browser.tsx";
import TextareaPlugin from "../plugins/ui/textarea/src/browser.tsx";
import WorkspaceSettingsPlugin from "../plugins/ui/workspace-settings/src/browser.tsx";
import SettingsView from "../plugins/page/settings/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { createRoot } = __modules["react-dom/client"] as typeof import("react-dom/client");

const op = (name: string, owner: string): OperationDescriptor => ({ name, owner, description: name });
const protectedResource = op("pairing.oauth-protected-resource", "auth");
const pairingHint = op("auth.pairing.hint", "auth");
const ADMIN_OPS: readonly OperationDescriptor[] = [
  op("workspace.current", "workspace"),
  op("workspace.update-settings", "workspace"),
  op("workspace.navigation", "workspace"),
  op("template.state", "product-management"),
  op("marketplace.list", "marketplace"),
  op("workspace.plugins", "workspace"),
  op("pairing.approve", "auth"),
  op("graph.counts", "graph"),
];

const DATA: Readonly<Record<string, GraphRow>> = {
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
  "workspace.plugins": { plugins: [] },
  "graph.counts": {},
};

const WIDGETS = Object.entries({
  "ui.alert": AlertPlugin,
  "ui.badge": BadgePlugin,
  "ui.button": ButtonPlugin,
  "ui.card": CardPlugin,
  "ui.collection-view": CollectionViewPlugin,
  "ui.definition-list": DefinitionListPlugin,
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
  "ui.page-loading": PageLoadingPlugin,
  "ui.stack": StackPlugin,
  "ui.table": TablePlugin,
  "ui.textarea": TextareaPlugin,
  "ui.workspace-settings": WorkspaceSettingsPlugin,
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

function settingsContext(
  slots: ReturnType<typeof loadSlots>,
  operations: readonly OperationDescriptor[],
  invoke: (name: string) => Promise<GraphRow>,
  onTitle: (key: string, title: string) => void,
) {
  return buildRootContext(slots, "page.settings", { operations, signal: new AbortController().signal }, invoke, {
    route: ["settings"],
    pages: [],
    reload: () => undefined,
    setPageTitle: onTitle,
  });
}

async function defaultInvoke(
  name: string,
  input?: Parameters<UiComponentContext["invoke"]>[1],
  signal?: AbortSignal,
): Promise<GraphRow> {
  if (name === protectedResource.name) {
    return graphRow.parse(await webInvoke(name, graphRow.parse(input ?? {}), signal ?? new AbortController().signal));
  }
  return Promise.resolve(DATA[name] ?? {});
}

async function mountSettings(
  onTitle: (key: string, title: string) => void,
  invokeOverride?: (name: string) => Promise<GraphRow>,
) {
  installLocalization(makeI18n());
  const react = { slot: "component", version: "1.0.0", framework: "react" } as const;
  const slots = loadSlots(
    WIDGETS.map(([id, render], i) => ({ ...react, url: `/c${String(i)}.js`, componentId: id, render })),
  );
  const invoke = invokeOverride ?? defaultInvoke;
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const renderWith = async (operations: readonly OperationDescriptor[]) => {
    const ctx = settingsContext(slots, operations, invoke, onTitle);
    const view = SharedReact.createElement(
      UiRuntimeContext.Provider,
      { value: ctx },
      SharedReact.createElement(slots.component("page.settings"), { context: ctx }),
    );
    await SharedReact.act(() => {
      root.render(view);
    });
    await flush();
  };
  await renderWith(ADMIN_OPS);
  return {
    host,
    text: () => host.textContent,
    rerenderOperations: renderWith,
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
  const container = host.querySelector<HTMLElement>('[data-testid="pairing-steps"]');
  assert.ok(container);
  assert.equal(container.classList.contains("ui-stack-steps"), false);
  const cards = host.querySelector<HTMLElement>('[data-testid="pairing-step-cards"]');
  assert.ok(cards);
  assert.equal(cards.tagName, "OL");
  const items = [...cards.querySelectorAll<HTMLElement>(":scope > li")];
  assert.equal(items.length, 3);
  assert.deepEqual(
    items.map((step) => step.querySelector(".ui-badge")?.textContent.trim()),
    ["01", "02", "03"],
  );
  assert.ok(items[0]?.textContent.includes("Запустите команду"));
  assert.ok(items[0]?.textContent.includes("Выполните команду выше"));
  assert.ok(items[1]?.textContent.includes("Введите короткий код"));
  assert.ok(items[2]?.textContent.includes("Проверьте имя клиента"));
  return container;
}

function assertPairingRows(container: HTMLElement): void {
  const list = container.querySelector<HTMLElement>('dl.ui-definition-list-ruled[data-variant="ruled"]');
  assert.ok(list);
  const rows = [...list.querySelectorAll<HTMLElement>(":scope > .ui-definition-row")];
  assert.equal(rows.length, 2);
  const addressRow = rows[0];
  const channelRow = rows[1];
  assert.ok(addressRow && channelRow);
  assert.equal(addressRow.getAttribute("data-align"), "start");
  assert.equal(addressRow.querySelector("dt")?.textContent.trim(), "Адрес сервера");
  assert.ok(addressRow.querySelector('[data-testid="pairing-origin"]'));
  assert.ok(addressRow.querySelector('[data-testid="pairing-origin-copy"]'));
  assert.equal(addressRow.querySelector('[data-testid^="pairing-command-"]'), null);
  assert.equal(channelRow.getAttribute("data-align"), "start");
  assert.equal(channelRow.querySelector("dt")?.textContent.trim(), "Способ подключения");
  const channelValue = channelRow.querySelector("dd");
  assert.ok(channelValue);
  assert.ok(channelValue.textContent.includes("CLI"));
  const cliCommand = channelValue.querySelector<HTMLElement>('[data-testid="pairing-command-cli-0"]');
  const nameHint = channelValue.querySelector<HTMLElement>('[data-testid="pairing-cli-name-hint"]');
  const cards = channelValue.querySelector<HTMLElement>('[data-testid="pairing-step-cards"]');
  assert.ok(cliCommand && nameHint && cards);
  assert.ok(nameHint.textContent.includes("--name"));
}

function assertPairingForm(section: HTMLElement): void {
  const confirmSection = section.querySelector<HTMLElement>('[data-testid="pairing-confirm-section"]');
  assert.ok(confirmSection);
  assert.ok(confirmSection.textContent.includes("Подтвердить запрос"));
  const layout = section.querySelector<HTMLElement>(".ui-form-layout");
  assert.ok(layout);
  assert.equal(layout.getAttribute("data-variant"), "inline");
  assert.equal(layout.className.includes("min-[561px]"), false);
  const form = section.querySelector<HTMLFormElement>("form.ui-form");
  assert.ok(form?.classList.contains("ui-form-embedded"));
  const field = layout.querySelector<HTMLElement>(".ui-form-field");
  const actions = layout.querySelector<HTMLElement>(".ui-form-actions");
  assert.ok(field && actions);
  assert.equal(field.parentElement, layout);
  assert.equal(actions.parentElement, layout);
  const submit = actions.querySelector<HTMLButtonElement>('button[type="submit"]');
  assert.ok(submit);
  assert.equal(submit.textContent.trim(), "Проверить код");
  assert.equal(submit.getAttribute("data-size"), "field");
  assert.equal(submit.className.includes("!h-[var(--control-page)]"), false);
}

function assertPairingOrder(container: HTMLElement): void {
  const channelRow = container.querySelector<HTMLElement>(
    "dl.ui-definition-list-ruled > .ui-definition-row:nth-child(2)",
  );
  const channelSwitch = channelRow?.querySelector<HTMLElement>('[data-testid="pairing-channel-cli"]');
  const command = container.querySelector<HTMLElement>('[data-testid="pairing-command-cli-0"]');
  const hint = container.querySelector<HTMLElement>('[data-testid="pairing-cli-name-hint"]');
  const cards = container.querySelector<HTMLElement>('[data-testid="pairing-step-cards"]');
  assert.ok(channelSwitch && command && hint && cards);
  assert.equal(
    channelSwitch.compareDocumentPosition(command) & Node.DOCUMENT_POSITION_FOLLOWING,
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  assert.equal(
    command.compareDocumentPosition(hint) & Node.DOCUMENT_POSITION_FOLLOWING,
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  assert.equal(
    hint.compareDocumentPosition(cards) & Node.DOCUMENT_POSITION_FOLLOWING,
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
}

function assertPairingSetup(section: HTMLElement, first: HTMLElement): void {
  assertPairingRows(first);
  assertPairingOrder(first);
  assertPairingForm(section);
}

async function assertMcpGroups(host: HTMLElement): Promise<void> {
  const mcpButton = host.querySelector<HTMLButtonElement>('[data-testid="pairing-channel-mcp"]');
  assert.ok(mcpButton);
  await SharedReact.act(() => {
    mcpButton.click();
  });
  await flush();
  assert.equal(host.querySelector('[data-testid="pairing-step-cards"]'), null);
  const channelValue = host.querySelector<HTMLElement>(
    "dl.ui-definition-list-ruled > .ui-definition-row:nth-child(2) > dd",
  );
  assert.ok(channelValue);
  const stdio = channelValue.querySelector<HTMLElement>('[data-testid="pairing-mcp-stdio"]');
  const oauth = channelValue.querySelector<HTMLElement>('[data-testid="pairing-mcp-oauth"]');
  assert.ok(stdio && oauth);
  assert.ok(stdio.textContent.includes("Локальный MCP (stdio)"));
  assert.ok(stdio.querySelector('[data-testid="pairing-command-mcp-0"]'));
  assert.ok(stdio.querySelector('[data-testid="pairing-command-mcp-1"]'));
  assert.ok(oauth.textContent.includes("Удалённый MCP (OAuth 2.1)"));
  const origin = typeof location === "undefined" ? "" : location.origin;
  if (origin.startsWith("https://")) {
    assert.ok(oauth.querySelector('[data-testid="pairing-mcp-oauth-endpoint"]'));
  } else {
    assert.equal(oauth.querySelector('[data-testid="pairing-mcp-oauth-endpoint"]'), null);
    assert.ok(oauth.querySelector('[data-testid="pairing-mcp-oauth-http-note"]'));
  }
}

async function assertLoadingHeading(section: string, title: string, pendingOp: string): Promise<void> {
  location.hash = `#settings?section=${section}`;
  const never = new Promise<GraphRow>(() => undefined);
  const view = await mountSettings(
    () => undefined,
    (name) => (name === pendingOp ? never : Promise.resolve(DATA[name] ?? {})),
  );
  try {
    const container = view.host.querySelector<HTMLElement>(`[data-settings-section="${section}"]`);
    assert.ok(container);
    const labelledBy = container.getAttribute("aria-labelledby");
    assert.ok(labelledBy);
    const heading = view.host.querySelector<HTMLElement>(`h1[id="${labelledBy}"]`);
    assert.ok(heading);
    assert.equal(heading.textContent, title);
    const progress = container.querySelector('[role="progressbar"][data-testid="page-loading-strip"]');
    assert.ok(progress);
    assert.ok(progress.getAttribute("aria-label")?.trim());
    assert.ok(progress.querySelector('[data-state="indeterminate"]'));
  } finally {
    await view.dispose();
  }
}

void test("settings sections keep their accessible heading while cold data loads", async () => {
  const cases = [
    ["space", "Пространство", "workspace.current"],
    ["navigation", "Навигация пространства", "workspace.current"],
    ["plugins", "Плагины пространства", "workspace.plugins"],
    ["catalogs", "Каталоги плагинов", "marketplace.list"],
  ] as const;
  for (const [section, title, pendingOp] of cases) await assertLoadingHeading(section, title, pendingOp);
});

async function withHttpsRemoteMcp(
  origin: string,
  responder: (url: string) => Response,
  run: () => Promise<void>,
): Promise<void> {
  const prevOrigin = Object.getOwnPropertyDescriptor(location, "origin");
  const prevFetch = globalThis.fetch;
  Object.defineProperty(location, "origin", { value: origin, configurable: true });
  globalThis.fetch = ((input: RequestInfo | URL) =>
    Promise.resolve(
      responder(typeof input === "string" ? input : input instanceof URL ? input.href : input.url),
    )) as typeof fetch;
  try {
    await run();
  } finally {
    globalThis.fetch = prevFetch;
    if (prevOrigin) Object.defineProperty(location, "origin", prevOrigin);
    else delete (location as { origin?: string }).origin;
  }
}

async function openMcpChannel(host: HTMLElement): Promise<HTMLElement> {
  const mcpButton = host.querySelector<HTMLButtonElement>('[data-testid="pairing-channel-mcp"]');
  assert.ok(mcpButton);
  await SharedReact.act(() => {
    mcpButton.click();
  });
  await flush();
  const oauth = host.querySelector<HTMLElement>('[data-testid="pairing-mcp-oauth"]');
  assert.ok(oauth);
  return oauth;
}

async function assertHttpsMcpCase(
  origin: string,
  responder: (url: string) => Response,
  check: (oauth: HTMLElement) => void,
): Promise<void> {
  const requested: string[] = [];
  location.hash = "#settings?section=pairing";
  await withHttpsRemoteMcp(
    origin,
    (url) => {
      requested.push(url);
      return responder(url);
    },
    async () => {
      const view = await mountSettings(() => undefined);
      try {
        const oauth = await openMcpChannel(view.host);
        assert.deepEqual(requested, ["/.well-known/oauth-protected-resource"]);
        check(oauth);
      } finally {
        await view.dispose();
      }
    },
  );
}

void test("remote MCP card checks protected-resource metadata on HTTPS before exposing /mcp", async () => {
  const origin = "https://madarch.example";
  await assertHttpsMcpCase(
    origin,
    () => new Response(JSON.stringify({ error: "invalid_request" }), { status: 404 }),
    (oauth) => {
      assert.equal(oauth.querySelector('[data-testid="pairing-mcp-oauth-endpoint"]'), null);
      assert.equal(oauth.querySelector('[data-testid="pairing-mcp-oauth-http-note"]'), null);
      assert.ok(oauth.querySelector('[data-testid="pairing-mcp-oauth-unavailable-note"]'));
      assert.ok(oauth.textContent.includes("Недоступно"));
    },
  );
  await assertHttpsMcpCase(
    origin,
    () =>
      Response.json({
        resource: `${origin}/mcp`,
        authorization_servers: [origin],
        bearer_methods_supported: ["header"],
        scopes_supported: ["read"],
      }),
    (oauth) => {
      const endpoint = oauth.querySelector('[data-testid="pairing-mcp-oauth-endpoint"]');
      assert.ok(endpoint);
      assert.ok(endpoint.textContent.includes(`${origin}/mcp`));
      assert.equal(oauth.querySelector('[data-testid="pairing-mcp-oauth-unavailable-note"]'), null);
    },
  );
});

void test("remote MCP card hides /mcp when workspace configuration changes and MCP becomes unavailable at the same URL", async () => {
  const origin = "https://madarch.example";
  const metadataUrl = "/.well-known/oauth-protected-resource";
  const requested: string[] = [];
  let available = true;
  location.hash = "#settings?section=pairing";
  await withHttpsRemoteMcp(
    origin,
    (url) => {
      requested.push(url);
      return available
        ? Response.json({
            resource: `${origin}/mcp`,
            authorization_servers: [origin],
            bearer_methods_supported: ["header"],
            scopes_supported: ["read"],
          })
        : new Response(JSON.stringify({ error: "invalid_request" }), { status: 404 });
    },
    async () => {
      const view = await mountSettings(() => undefined);
      try {
        const oauth = await openMcpChannel(view.host);
        assert.deepEqual(requested, [metadataUrl]);
        assert.ok(oauth.querySelector('[data-testid="pairing-mcp-oauth-endpoint"]'));
        available = false;
        await view.rerenderOperations([...ADMIN_OPS]);
        assert.deepEqual(requested, [metadataUrl, metadataUrl]);
        assert.equal(oauth.querySelector('[data-testid="pairing-mcp-oauth-endpoint"]'), null);
        assert.ok(oauth.querySelector('[data-testid="pairing-mcp-oauth-unavailable-note"]'));
        assert.ok(oauth.textContent.includes("Недоступно"));
      } finally {
        await view.dispose();
      }
    },
  );
});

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
    await assertMcpGroups(view.host);
  } finally {
    await view.dispose();
  }
});

async function submitPairingCode(host: HTMLElement, code: string): Promise<void> {
  const input = host.querySelector<HTMLInputElement>('[data-testid="pairing-confirm-section"] input');
  const submit = host.querySelector<HTMLButtonElement>('[data-testid="pairing-confirm-section"] button[type="submit"]');
  assert.ok(input && submit);
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
  await SharedReact.act(() => {
    input.focus();
    descriptor?.set?.call(input, code);
    const props = reactInputProps(input);
    if (props) {
      props.onChange?.({ target: input, currentTarget: input });
    } else {
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
  });
  await flush();
  await SharedReact.act(() => {
    submit.click();
  });
  await flush();
}

void test("missing or expired pairing code shows inline error without opening the consent modal", async () => {
  location.hash = "#settings?section=pairing";
  const view = await mountSettings(
    () => undefined,
    (name) =>
      name === pairingHint.name ? Promise.resolve({ name: "", pending: false }) : Promise.resolve(DATA[name] ?? {}),
  );
  try {
    await view.rerenderOperations([...ADMIN_OPS, pairingHint]);
    await submitPairingCode(view.host, "ABCD-1234");
    const section = view.host.querySelector<HTMLElement>('[data-settings-section="pairing"] section');
    assert.ok(section);
    assert.equal(section.getAttribute("data-state"), "error");
    assert.equal(document.querySelector('[role="dialog"]'), null);
    assert.ok(view.text().includes("Код истёк или не найден."));
    assert.ok(view.text().includes("Запустите команду подключения заново"));
  } finally {
    await view.dispose();
  }
});

void test("unavailable pairing hint keeps the entered code, shows retryable error, and opens only when found", async () => {
  location.hash = "#settings?section=pairing";
  let hintAttempts = 0;
  const view = await mountSettings(
    () => undefined,
    (name) => {
      if (name === pairingHint.name) {
        hintAttempts += 1;
        if (hintAttempts === 1) return Promise.reject(Object.assign(new Error("Service Unavailable"), { status: 503 }));
        return Promise.resolve({ name: "CLI laptop", pending: true });
      }
      return Promise.resolve(DATA[name] ?? {});
    },
  );
  try {
    await view.rerenderOperations([...ADMIN_OPS, pairingHint]);
    await submitPairingCode(view.host, "ABCD-5678");
    const section = view.host.querySelector<HTMLElement>('[data-settings-section="pairing"] section');
    const input = view.host.querySelector<HTMLInputElement>('[data-testid="pairing-confirm-section"] input');
    const submit = view.host.querySelector<HTMLButtonElement>(
      '[data-testid="pairing-confirm-section"] button[type="submit"]',
    );
    assert.ok(section && input && submit);
    assert.equal(section.getAttribute("data-state"), "error");
    assert.equal(input.value, "ABCD-5678");
    assert.equal(document.querySelector('[role="dialog"]'), null);
    assert.ok(view.text().includes("Не удалось проверить код"));
    assert.equal(submit.textContent.trim(), "Проверить код");
    await SharedReact.act(() => {
      submit.click();
    });
    await flush();
    assert.equal(hintAttempts, 2);
    assert.equal(section.getAttribute("data-state"), "confirm");
    assert.equal(document.querySelector('[role="dialog"]'), null);
  } finally {
    await view.dispose();
  }
});
