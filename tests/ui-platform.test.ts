import "../plugins/renderer/mermaid/src/dom-init.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { uiPlugin, type UiContribution, type UiToken } from "../packages/contracts/ui/src/index.ts";
import { PLATFORM_MODULES } from "../plugins/interface/web/src/platform.ts";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import { createThemeDefault, themeDefaultUi } from "../plugins/ui/theme-default/src/index.ts";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import ChoiceMenuPlugin from "../plugins/ui/choice-menu/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import SheetPlugin from "../plugins/ui/sheet/src/browser.tsx";
import { AlphaWidget, BetaWidget, SharedReact, startWebServer, writeTempPlugin } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function assertPlatformEndpoints(base: string): Promise<void> {
  const htmlRes = await fetch(`${base}/`);
  assert.equal(htmlRes.status, 200);
  const csp = htmlRes.headers.get("content-security-policy") ?? "";
  assert.match(csp, /script-src 'self' 'sha256-[A-Za-z0-9+/=]+'/);
  const html = await htmlRes.text();
  const match = /<script type="importmap">([^<]+)<\/script>/.exec(html);
  assert.ok(match?.[1]);
  const map = JSON.parse(match[1]) as { imports: Record<string, string> };
  for (const mod of PLATFORM_MODULES) {
    const url = map.imports[mod];
    assert.ok(url, `missing importmap entry for ${mod}`);
    const res = await fetch(`${base}${url}`);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /\/platform\/runtime\.js/);
  }
  const runtime = await fetch(`${base}/platform/runtime.js`);
  assert.equal(runtime.status, 200);
  assert.match(runtime.headers.get("content-type") ?? "", /javascript/);
}

const reactSlot = { slot: "component", version: "1.0.0", framework: "react" } as const;

void test("web serves shared React platform runtime and replaceable theme CSS", async () => {
  const portA = 17911;
  const portB = 17912;
  const altToken: UiToken = { name: "ui.theme-alt", version: "1.0.0" };
  const altTheme = uiPlugin(altToken, {
    slot: "theme",
    version: "1.0.0",
    themeId: "alt-contrast",
    css: `:root { --bg-page: #101010; --madarch-alt-theme: "ok"; }`,
  });
  const serverA = startWebServer(portA);
  const serverB = startWebServer(portB, altTheme, altToken);
  try {
    await serverA.start();
    const baseA = `http://127.0.0.1:${String(portA)}`;
    await assertPlatformEndpoints(baseA);
    const cssA = await (await fetch(`${baseA}/web.css`)).text();
    assert.match(cssA, /--bg-page:/);
    assert.match(cssA, /--action-bg:/);
    assert.doesNotMatch(cssA, /--madarch-alt-theme/);
    await serverA.stop();

    await serverB.start();
    const baseB = `http://127.0.0.1:${String(portB)}`;
    const cssB = await (await fetch(`${baseB}/web.css`)).text();
    assert.match(cssB, /--madarch-alt-theme:\s*"ok"/);
    assert.doesNotMatch(cssB, /--action-bg:/);
  } finally {
    await serverA.stop().catch(() => {});
    await serverB.stop().catch(() => {});
  }
});

async function assertExternalBundle(base: string, componentId: string): Promise<void> {
  const list = (await (await fetch(`${base}/api/ui`)).json()) as UiContribution[];
  const item = list.find((c) => c.componentId === componentId);
  assert.equal(item?.framework, "react");
  const code = await (await fetch(`${base}${item.url}`)).text();
  assert.match(code, /from"react"/);
  assert.match(code, /from"@madarch\/contract-ui"/);
  assert.ok(code.length < 2000);
}

async function assertConnectedCss(base: string): Promise<void> {
  const res = await fetch(`${base}/web.css`);
  assert.equal(res.status, 200);
  const css = await res.text();
  assert.match(css, /width: 137px;/);
  assert.match(css, /width: 139px;/);
  assert.doesNotMatch(css, /width: 149px;/);
}

void test("CSS includes only connected browser modules and keeps platform imports external", async () => {
  const alphaSrc = `import { useState } from "react";\nimport { cn } from "@madarch/contract-ui";\nexport default function Alpha() { const [n] = useState(0); return <div className={cn("w-[137px]")}>{n}</div>; }\n`;
  const betaSrc = `import { useState } from "react";\nimport { cn } from "@madarch/contract-ui";\nexport default function Beta() { const [n] = useState(0); return <div className={cn("w-[139px]")}>{n}</div>; }\n`;
  const alpha = writeTempPlugin("alpha", alphaSrc);
  const beta = writeTempPlugin("beta", betaSrc);
  const tokenA: UiToken = { name: "ui.test-alpha", version: "1.1.0" };
  const tokenB: UiToken = { name: "ui.test-beta", version: "2.0.0" };
  const unused = writeTempPlugin("unused", 'export default () => <div className="w-[149px]" />;', "plugins");
  const server = startWebServer(
    17913,
    createThemeDefault(),
    themeDefaultUi,
    [tokenA, tokenB],
    [
      uiPlugin(tokenA, {
        ...reactSlot,
        version: "1.1.0",
        componentId: "ui.alpha",
        entry: alpha.file,
      }),
      uiPlugin(tokenB, {
        ...reactSlot,
        componentId: "ui.beta",
        entry: beta.file,
      }),
    ],
  );
  try {
    await server.start();
    const base = "http://127.0.0.1:17913";
    await assertExternalBundle(base, "ui.alpha");
    await assertConnectedCss(base);
    await assertExternalBundle(base, "ui.beta");
  } finally {
    await server.stop().catch(() => {});
    alpha.cleanup();
    beta.cleanup();
    unused.cleanup();
  }
});

async function mountReactDemoPage(): Promise<HTMLElement> {
  const slots = loadSlots([
    {
      slot: "page",
      version: "1.0.0",
      url: "/ui/0.js",
      pageId: "react-demo",
      page: {
        id: "react-demo",
        nodes: [
          { componentId: "ui.alpha", instanceId: "alpha-1" },
          { componentId: "ui.beta", instanceId: "beta-1" },
        ],
      },
    },
    { ...reactSlot, url: "/ui/1.js", componentId: "ui.button", render: ButtonPlugin },
    { ...reactSlot, url: "/ui/2.js", componentId: "ui.icon", render: IconPlugin },
    { ...reactSlot, url: "/ui/3.js", componentId: "ui.sheet", render: SheetPlugin },
    { ...reactSlot, url: "/ui/6.js", componentId: "ui.choice-menu", render: ChoiceMenuPlugin },
    { ...reactSlot, url: "/ui/4.js", componentId: "ui.alpha", render: AlphaWidget },
    { ...reactSlot, url: "/ui/5.js", componentId: "ui.beta", render: BetaWidget },
  ]);
  let pageEl: HTMLElement | undefined;
  await SharedReact.act(async () => {
    pageEl = await slots.renderPage("react-demo", [], () => Promise.resolve({}), new AbortController().signal);
  });
  assert.ok(pageEl);
  document.body.append(pageEl);
  return pageEl;
}

void test("two React component plugins share one React instance with working hooks and Radix portals", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.body.replaceChildren();
  const errors: unknown[] = [];
  const origError = console.error;
  console.error = (...args: unknown[]) => {
    errors.push(args);
  };
  try {
    const pageEl = await mountReactDemoPage();
    const alphaBtn = pageEl.querySelector<HTMLButtonElement>("[data-testid='alpha-inc']");
    const betaBtn = pageEl.querySelector<HTMLButtonElement>("[data-testid='beta-inc']");
    const openBtn = pageEl.querySelector<HTMLButtonElement>("[data-testid='alpha-open']");
    const menuBtn = pageEl.querySelector<HTMLButtonElement>("[data-testid='beta-open']");
    assert.ok(alphaBtn && betaBtn && openBtn && menuBtn);
    await SharedReact.act(() => {
      alphaBtn.click();
      betaBtn.click();
    });
    await SharedReact.act(() => {
      openBtn.click();
      menuBtn.click();
    });
    assert.equal(alphaBtn.textContent, "Alpha 1");
    assert.equal(betaBtn.textContent, "Beta 1");
    assert.match(document.body.textContent, /Shared React portal body/);
    assert.match(document.body.textContent, /Beta option B/);
    assert.equal(errors.length, 0, `Unexpected console.error: ${JSON.stringify(errors)}`);
    document.body.replaceChildren();
  } finally {
    console.error = origError;
  }
});

void test("served theme CSS includes responsive project heading and overview styles", async () => {
  const entries = [
    ["ui.page-header", "../plugins/ui/page-header/src/browser.tsx"],
    ["ui.evidence-panel", "../plugins/ui/evidence-panel/src/browser.tsx"],
  ] as const;
  const tokens: UiToken[] = entries.map(([name]) => ({ name, version: "1.0.0" }));
  const plugins = tokens.map((token, i) =>
    uiPlugin(token, {
      ...reactSlot,
      componentId: token.name,
      entry: new URL(entries[i]?.[1] ?? "", import.meta.url).pathname,
    }),
  );
  const server = startWebServer(17918, createThemeDefault(), themeDefaultUi, tokens, plugins);
  await server.start();
  try {
    const css = await (await fetch("http://127.0.0.1:17918/web.css")).text();
    assert.match(css, /font-size: 21px/);
    assert.match(css, /font-size: 26px/);
    assert.ok(css.includes(".text-lg"));
    assert.ok(css.includes(".lg\\:text-xl"));
  } finally {
    await server.stop();
  }
});
