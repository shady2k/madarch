import "./dom.ts";
import { expect, test } from "bun:test";
import { createElement } from "react";
import { installLocalization, localization } from "../packages/contracts/i18n/src/index.ts";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import { mountWorkspaceRoot } from "../plugins/interface/web/src/react-mount.tsx";
import { OAuthConsentRoot } from "../plugins/interface/web/src/oauth-consent.tsx";
import { bootLocalization } from "../plugins/platform/i18n/src/browser.ts";
import AlertPlugin from "../plugins/ui/alert/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import CardPlugin from "../plugins/ui/card/src/browser.tsx";
import FormPlugin from "../plugins/ui/form/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const react = { slot: "component", version: "1.0.0", framework: "react" } as const;
const slots = loadSlots([
  { ...react, componentId: "ui.alert", url: "/ui/alert.js", render: AlertPlugin },
  { ...react, componentId: "ui.button", url: "/ui/button.js", render: ButtonPlugin },
  { ...react, componentId: "ui.card", url: "/ui/card.js", render: CardPlugin },
  { ...react, componentId: "ui.form", url: "/ui/form.js", render: FormPlugin },
  { ...react, componentId: "ui.input", url: "/ui/input.js", render: InputPlugin },
  { ...react, componentId: "ui.page-header", url: "/ui/page-header.js", render: PageHeaderPlugin },
]);
const SIGNED_IN = {
  client_id: "client-1",
  client_name: "OpenBot",
  workspace_id: "ws-1",
  resource: "https://m.example/mcp",
  actions: ["read", "create"],
  types: ["task", "adr"],
  authenticated: true,
  principal_id: "alice",
};
const originalFetch = globalThis.fetch;
async function flush(): Promise<void> {
  await SharedReact.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}
async function render(lang: "en" | "ru", payload: Record<string, unknown>): Promise<HTMLElement> {
  localStorage.setItem("madarch.language", lang);
  await bootLocalization({});
  globalThis.fetch = (() =>
    Promise.resolve(
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    )) as unknown as typeof fetch;
  const host = document.createElement("div");
  document.body.append(host);
  await SharedReact.act(() => {
    mountWorkspaceRoot(host, createElement(OAuthConsentRoot, { slots }));
  });
  await flush();
  return host;
}
function cleanup(previousRuntime: ReturnType<typeof localization>, lang: string | null) {
  globalThis.fetch = originalFetch;
  installLocalization(previousRuntime);
  document.body.replaceChildren();
  if (lang === null) localStorage.removeItem("madarch.language");
  else localStorage.setItem("madarch.language", lang);
}
test("consent screen renders real UI Kit components with requests and rights in English", async () => {
  const previousRuntime = localization();
  const previousLang = localStorage.getItem("madarch.language");
  const previousUrl = location.pathname + location.search;
  history.replaceState({}, "", "/oauth/authorize?client_id=client-1&state=s1");
  try {
    const host = await render("en", SIGNED_IN);
    expect(host.querySelector("form")).not.toBeNull();
    expect(host.querySelector("h1")?.textContent).toContain("Authorization request");
    expect(host.textContent).toContain("OpenBot");
    expect(host.textContent).toContain("ws-1");
    expect(host.textContent).toContain("https://m.example/mcp");
    expect(host.textContent).toContain("Requested actions");
    expect(host.textContent).toContain("Read");
    expect(host.textContent).toContain("Create");
    expect(host.textContent).toContain("Requested types");
    expect(host.textContent).toContain("task");
    expect(host.textContent).toContain("adr");
    const buttons = [...host.querySelectorAll("button")].map((button) => button.textContent);
    expect(buttons).toEqual(["Allow access", "Deny"]);
  } finally {
    cleanup(previousRuntime, previousLang);
    history.replaceState({}, "", previousUrl);
  }
});
test("consent screen renders Russian localization and login form for a signed-out visitor", async () => {
  const previousRuntime = localization();
  const previousLang = localStorage.getItem("madarch.language");
  const previousUrl = location.pathname + location.search;
  history.replaceState({}, "", "/oauth/authorize?client_id=client-1");
  try {
    const host = await render("ru", { ...SIGNED_IN, authenticated: false });
    expect(host.textContent).toContain("Запрос авторизации");
    expect(host.textContent).toContain("OpenBot");
    expect(host.textContent).toContain("Запрашиваемые действия");
    expect(host.textContent).toContain("Чтение");
    expect(host.textContent).toContain("Создание");
    expect(host.textContent).toContain("Запрашиваемые типы");
    expect(host.querySelector("h1")?.textContent).toContain("Запрос авторизации");
    expect(host.textContent).toContain("Вход");
    expect(host.querySelector("input")?.getAttribute("placeholder")).toBe("Код входа");
    expect(host.querySelector("button")?.textContent).toBe("Войти");
  } finally {
    cleanup(previousRuntime, previousLang);
    history.replaceState({}, "", previousUrl);
  }
});
