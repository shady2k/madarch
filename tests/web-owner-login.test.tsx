import { z } from "zod";
import { graphValue } from "../packages/contracts/graph/src/index.ts";
import "./dom.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spyOn, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { installLocalization, localization } from "../packages/contracts/i18n/src/index.ts";
import { OwnerLoginRoot } from "../plugins/interface/web/src/oauth-consent.tsx";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import { bootLocalization } from "../plugins/platform/i18n/src/browser.ts";
import AlertPlugin from "../plugins/ui/alert/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import PageLoadingPlugin from "../plugins/ui/page-loading/src/browser.tsx";
import FormPlugin from "../plugins/ui/form/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import ToastPlugin from "../plugins/ui/toast/src/browser.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined }).IS_REACT_ACT_ENVIRONMENT = true;

const react = { slot: "component", version: "1.0.0", framework: "react" } as const;
const slots = loadSlots([
  { ...react, componentId: "ui.alert", url: "/ui/alert.js", render: AlertPlugin },
  { ...react, componentId: "ui.button", url: "/ui/button.js", render: ButtonPlugin },
  { ...react, componentId: "ui.page-loading", url: "/ui/page-loading.js", render: PageLoadingPlugin },
  { ...react, componentId: "ui.form", url: "/ui/form.js", render: FormPlugin },
  { ...react, componentId: "ui.form-actions", url: "/ui/form-actions.js", render: FormPlugin },
  { ...react, componentId: "ui.form-field", url: "/ui/form-field.js", render: FormPlugin },
  { ...react, componentId: "ui.input", url: "/ui/input.js", render: InputPlugin },
  { ...react, componentId: "ui.toast", url: "/ui/toast.js", render: ToastPlugin },
]);

type OwnerLoginProps = Parameters<typeof OwnerLoginRoot>[0];
type FetchHandler = () => Promise<Response>;
interface FetchCall {
  readonly url: string;
  readonly init: RequestInit | undefined;
}

function query(root: ParentNode, selector: string): HTMLElement {
  const node = root.querySelector(selector);
  assert.ok(node, `missing element ${selector}`);
  return node as HTMLElement;
}

function attribute(root: ParentNode, selector: string, name: string): string | null {
  return query(root, selector).getAttribute(name);
}

function text(root: ParentNode, selector: string): string {
  return query(root, selector).textContent;
}

function toastText(root: ParentNode): string {
  const toast = root.querySelector('[data-testid="ui-toast"] [role="alert"]');
  return toast ? toast.textContent : "";
}

function ownerButton(root: ParentNode): HTMLButtonElement {
  return query(root, "form button, main button") as HTMLButtonElement;
}

function closeToastButton(root: ParentNode): HTMLButtonElement {
  return query(root, '[data-testid="ui-toast"] button') as HTMLButtonElement;
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function settle(action: () => void): Promise<void> {
  await act(async () => {
    action();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await flush();
}

async function mountOwner(
  props: Omit<OwnerLoginProps, "slots">,
  lang: "en" | "ru" = "en",
): Promise<{
  readonly host: HTMLElement;
  readonly cleanup: () => void;
}> {
  const previousRuntime = localization();
  const previousLang = localStorage.getItem("madarch.language");
  localStorage.setItem("madarch.language", lang);
  await bootLocalization({});
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(<OwnerLoginRoot slots={slots} {...props} />);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return {
    host,
    cleanup() {
      act(() => {
        root.unmount();
      });
      host.remove();
      installLocalization(previousRuntime);
      if (previousLang === null) localStorage.removeItem("madarch.language");
      else localStorage.setItem("madarch.language", previousLang);
    },
  };
}

function installReload(): { readonly calls: () => number; readonly restore: () => void } {
  const reload = spyOn(window.location, "reload").mockImplementation(() => {});
  return {
    calls: () => reload.mock.calls.length,
    restore: () => {
      reload.mockRestore();
    },
  };
}

function installFetch(handlers: readonly FetchHandler[]): {
  readonly calls: FetchCall[];
  readonly restore: () => void;
} {
  const original = globalThis.fetch;
  const calls: FetchCall[] = [];
  let index = 0;
  const mock = (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init });
    const handler = handlers[index];
    index += 1;
    return handler ? handler() : Promise.resolve(new Response(null, { status: 204 }));
  };
  const preconnect = typeof original.preconnect === "function" ? original.preconnect.bind(original) : undefined;
  globalThis.fetch = Object.assign(mock, preconnect ? { preconnect } : {}) as typeof fetch;
  return {
    calls,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

function requestJson(call: FetchCall) {
  const body = call.init?.body;
  if (typeof body !== "string") throw new Error("expected JSON request body");
  return graphValue.parse(JSON.parse(body));
}

type InputChange = (event: { target: { value: string }; currentTarget: { value: string } }) => void;
const reactInputProps = z.object({ onChange: z.custom<InputChange>((raw) => typeof raw === "function").optional() });
async function typeInput(input: HTMLInputElement, value: string): Promise<void> {
  const key = Object.keys(input).find((item) => item.startsWith("__reactProps$"));
  const onChange = key ? reactInputProps.safeParse(Reflect.get(input, key)).data?.onChange : undefined;
  await act(async () => {
    input.value = value;
    onChange?.({ target: { value }, currentTarget: { value } });
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function submit(form: HTMLFormElement): void {
  form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
}

function assertOwnerComposition(host: HTMLElement): void {
  const main = query(host, '[data-testid="owner-login"]');
  assert.ok(main.className.includes("owner-login"));
  assert.equal(host.querySelector(".ui-card"), null);
  assert.equal(text(host, '[data-testid="owner-login-brand-mark"]'), "m·");
  assert.equal(text(host, '[data-testid="owner-login-brand"]'), "m·madarch");
  assert.equal(text(host, '[data-testid="owner-login-brand"]').includes("v2"), false);
  assert.equal(text(host, "h1"), "Вход владельца");
  assert.equal(text(host, '[data-testid="owner-login-epigraph"]'), "Всё, что тебе нужно, уже есть в тебе");
  assert.equal(text(host, '[data-testid="owner-login-version"]'), "v2 · 3f956d7");
  assert.equal(main.getAttribute("data-build-sha"), "3f956d7");
  const buttons = [...host.querySelectorAll("button")];
  assert.equal(buttons.length, 1);
  const button = query(host, "button");
  assert.equal(button.textContent, "Войти");
  assert.equal(button.getAttribute("data-size"), "lg");
  assert.equal(button.getAttribute("data-full-width"), "true");
  assert.ok(button.className.includes("w-full"));
  assert.ok(button.className.includes("h-12"));
  assert.ok(button.className.includes("rounded-[calc(var(--radius-control)_+_2px)]"));
  const panel = button.parentElement;
  assert.ok(panel);
  assert.ok(panel.className.includes("owner-login-panel"));
  const epigraph = query(host, '[data-testid="owner-login-epigraph"]');
  const version = query(host, '[data-testid="owner-login-version"]');
  assert.equal(query(host, "footer").contains(version), true);
  assert.ok(epigraph.compareDocumentPosition(version) & Node.DOCUMENT_POSITION_FOLLOWING);
  assert.equal(host.textContent.includes("2.0.0"), false);
  assert.equal(host.textContent.includes("401"), false);
}

function assertOneClickLoading(host: HTMLElement): void {
  assert.equal(text(host, '[data-testid="owner-login-brand-mark"]'), "m·");
  assert.equal(host.querySelector("button"), null);
  const loading = query(host, '[data-testid="owner-login-loading"]');
  assert.equal(loading.getAttribute("role"), "status");
  assert.ok(loading.className.includes("owner-login-loading"));
  assert.ok(loading.querySelector('.page-loading-strip [data-state="indeterminate"]'));
  assert.equal(attribute(host, '[data-testid="owner-login"]', "aria-busy"), "true");
}

function assertSecretLoading(host: HTMLElement): void {
  assert.equal(host.querySelector("button"), null);
  assert.ok(query(host, '[data-testid="owner-login-loading"]'));
  const input = query(host, "input") as HTMLInputElement;
  assert.equal(input.disabled, true);
  assert.equal(input.getAttribute("data-size"), "lg");
}

test("owner login composes brand mark, single large button, epigraph and real build footer", async () => {
  const mounted = await mountOwner({ configured: true, requiresSecret: false, buildSha: "3F956D7abcdef" }, "ru");
  try {
    assertOwnerComposition(mounted.host);
  } finally {
    mounted.cleanup();
  }
});

test("owner login renders English epigraph and omits invalid build SHA", async () => {
  const mounted = await mountOwner({ configured: true, requiresSecret: false, buildSha: "not-a-sha" }, "en");
  try {
    assert.equal(text(mounted.host, "h1"), "Owner sign-in");
    assert.equal(text(mounted.host, "button"), "Sign in");
    assert.equal(
      text(mounted.host, '[data-testid="owner-login-epigraph"]'),
      "Everything you need is already within you",
    );
    assert.equal(text(mounted.host, '[data-testid="owner-login-version"]'), "v2");
    assert.equal(attribute(mounted.host, '[data-testid="owner-login"]', "data-build-sha"), null);
    assert.equal(mounted.host.textContent.includes("owner-login-"), false);
  } finally {
    mounted.cleanup();
  }
});

test("owner login loading keeps the brand in place and occupies the button slot", async () => {
  const mounted = await mountOwner({ configured: true, requiresSecret: false, mode: "loading" }, "en");
  try {
    assertOneClickLoading(mounted.host);
  } finally {
    mounted.cleanup();
  }
  const secret = await mountOwner({ configured: true, requiresSecret: true, mode: "loading" }, "en");
  try {
    assertSecretLoading(secret.host);
  } finally {
    secret.cleanup();
  }
});

test("one-click owner sign-in reports login and network failures through toasts", async () => {
  const mounted = await mountOwner({ configured: true, requiresSecret: false }, "en");
  const reload = installReload();
  const fetchStub = installFetch([
    () => Promise.resolve(new Response(null, { status: 401 })),
    () => Promise.reject(new TypeError("offline")),
  ]);
  try {
    await settle(() => {
      ownerButton(mounted.host).click();
    });
    assert.equal(reload.calls(), 0);
    assert.equal(mounted.host.querySelector('[data-testid="owner-login-loading"]'), null);
    assert.equal(ownerButton(mounted.host).disabled, false);
    assert.equal(toastText(mounted.host), "Sign-in failed. Try again.");
    assert.equal(mounted.host.querySelector("form [role='alert']"), null);
    await settle(() => {
      closeToastButton(mounted.host).click();
    });
    assert.equal(toastText(mounted.host), "");
    await settle(() => {
      ownerButton(mounted.host).click();
    });
    assert.equal(toastText(mounted.host), "Could not reach the server. Check your connection and try again.");
    await settle(() => {
      closeToastButton(mounted.host).click();
    });
    assert.equal(toastText(mounted.host), "");
  } finally {
    fetchStub.restore();
    reload.restore();
    mounted.cleanup();
  }
});

test("one-click owner sign-in reloads after success", async () => {
  const mounted = await mountOwner({ configured: true, requiresSecret: false }, "en");
  const reload = installReload();
  const fetchStub = installFetch([() => Promise.resolve(new Response(null, { status: 204 }))]);
  try {
    await settle(() => {
      ownerButton(mounted.host).click();
    });
    assert.equal(fetchStub.calls.length, 1);
    assert.equal(reload.calls(), 1);
    assert.equal(toastText(mounted.host), "");
  } finally {
    fetchStub.restore();
    reload.restore();
    mounted.cleanup();
  }
});

test("unavailable owner login uses a warning alert without a form or button", async () => {
  const mounted = await mountOwner({ configured: false, requiresSecret: false }, "ru");
  try {
    const panel = query(mounted.host, '[data-testid="owner-login-unavailable"]');
    assert.equal(panel.tagName, "DIV");
    const alert = query(panel, '[role="alert"]');
    assert.equal(alert.getAttribute("data-variant"), "warning");
    assert.equal(text(alert, "h5"), "Вход не настроен");
    assert.ok(alert.textContent.includes("Обратитесь к администратору сервера."));
    assert.equal(mounted.host.querySelector("form"), null);
    assert.equal(mounted.host.querySelector("button"), null);
    assert.equal(text(mounted.host, '[data-testid="owner-login-brand-mark"]'), "m·");
  } finally {
    mounted.cleanup();
  }
});

test("password owner login validates the secret with a field error", async () => {
  const mounted = await mountOwner({ configured: true, requiresSecret: true }, "en");
  const fetchStub = installFetch([]);
  try {
    const form = query(mounted.host, "form") as HTMLFormElement;
    const input = query(mounted.host, 'input[type="password"]') as HTMLInputElement;
    const button = query(mounted.host, "button") as HTMLButtonElement;
    assert.equal(input.getAttribute("data-size"), "lg");
    assert.equal(button.getAttribute("data-size"), "lg");
    assert.equal(button.getAttribute("data-full-width"), "true");
    assert.equal(button.textContent, "Sign in");
    await settle(() => {
      submit(form);
    });
    assert.equal(fetchStub.calls.length, 0);
    assert.equal(input.getAttribute("aria-invalid"), "true");
    const error = query(form, '[role="alert"]');
    assert.equal(error.textContent, "Enter the owner secret.");
    assert.ok(input.getAttribute("aria-describedby")?.split(" ").includes(error.id));
    assert.equal(toastText(mounted.host), "");
    await typeInput(input, "secret-1");
    assert.equal(form.querySelector('[role="alert"]'), null);
    assert.equal(input.getAttribute("aria-invalid"), null);
  } finally {
    fetchStub.restore();
    mounted.cleanup();
  }
});

test("password owner login reports HTTP failure by toast, then reloads", async () => {
  const mounted = await mountOwner({ configured: true, requiresSecret: true }, "en");
  const reload = installReload();
  const fetchStub = installFetch([
    () => Promise.resolve(new Response(null, { status: 401 })),
    () => Promise.resolve(new Response(null, { status: 204 })),
  ]);
  try {
    const form = query(mounted.host, "form") as HTMLFormElement;
    const input = query(mounted.host, 'input[type="password"]') as HTMLInputElement;
    await typeInput(input, "secret-1");
    await settle(() => {
      submit(form);
    });
    assert.equal(fetchStub.calls.length, 1);
    const call = fetchStub.calls[0];
    assert.ok(call);
    assert.equal(call.url, "/api/auth/local");
    assert.ok(call.init);
    assert.equal(call.init.method, "POST");
    assert.deepEqual(requestJson(call), { secret: "secret-1" });
    assert.equal(reload.calls(), 0);
    assert.equal(toastText(mounted.host), "Sign-in failed. Try again.");
    await settle(() => {
      closeToastButton(mounted.host).click();
    });
    await settle(() => {
      (query(form, 'button[type="submit"]') as HTMLButtonElement).click();
    });
    assert.equal(fetchStub.calls.length, 2);
    assert.equal(reload.calls(), 1);
  } finally {
    fetchStub.restore();
    reload.restore();
    mounted.cleanup();
  }
});

test("owner login screen classes are backed by the default theme", () => {
  const css = readFileSync(new URL("../plugins/ui/theme-default/src/styles/index.css", import.meta.url), "utf8");
  for (const selector of [
    ".owner-login {",
    ".owner-login-brand-mark {",
    ".owner-login-brand-name {",
    ".owner-login-caption {",
    ".owner-login-panel {",
    ".owner-login-loading {",
    ".owner-login-footer {",
    ".owner-login-epigraph {",
    ".owner-login-version {",
    ".owner-login-toast .ui-toast-viewport",
  ]) {
    assert.ok(css.includes(selector), `theme CSS missing ${selector}`);
  }
  assert.ok(css.includes("inline-size: 320px;"));
  assert.ok(css.includes("block-size: 48px;"));
  assert.match(css, /\.page-loading-strip \[data-state="indeterminate"\] \{[^}]*height:\s*100%;/);
});
