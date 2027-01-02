import "./dom.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { UiSlots } from "../packages/contracts/ui/src/index.ts";
import { workspaceModule } from "../plugins/interface/web/src/shell.ts";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import { uiAssets } from "../plugins/interface/web/src/ui-assets.ts";
import { workspaceLoaderScript } from "../plugins/interface/web/src/workspace-loader.ts";
import { launchCdpPage } from "./ui-browser-cdp.test.ts";

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

function makeRendererEl(tag: string, text: string, cls: string): HTMLElement {
  const el = document.createElement(tag);
  el.className = cls;
  el.textContent = text;
  return el;
}

function mountHost(tag = "div"): HTMLElement {
  const host = document.createElement(tag);
  document.body.append(host);
  return host;
}

void test("workspaceLoaderScript defers renderer imports and cache-busts retries", () => {
  const script = workspaceLoaderScript(
    [
      { slot: "component", componentId: "ui.shell", url: "/ui/0.js", version: "1.0.0" },
      { slot: "renderer", formats: ["mermaid", "mermaid-sequence"], url: "/ui/38.js", version: "1.0.0" },
    ],
    "ui.shell",
  );
  assert.match(script, /item\.slot === "renderer"/);
  assert.match(script, /lazyLoader\(item\.url\)/);
  assert.match(script, /retry=/);
});

void test("uiAssets css skips bundling renderer modules while preserving renderer styles", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-lazy-css-"));
  const rendererEntry = path.join(dir, "renderer.ts");
  fs.writeFileSync(
    rendererEntry,
    'import "unresolvable-heavy-mermaid";\nexport default () => "<div class=\\"text-sm diagram-mermaid-browser\\"></div>";\n',
  );
  try {
    const ui = uiAssets(() => [
      { slot: "theme", version: "1.0.0", themeId: "t", css: ".diagram-mermaid-browser { display: block; }" },
      { slot: "renderer", version: "1.0.0", entry: rendererEntry, formats: ["mermaid"] },
    ]);
    const css = await (await ui.css()).text();
    assert.match(css, /\.text-sm\s*\{/);
    assert.match(css, /\.diagram-mermaid-browser\s*\{/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test("loadSlots does not invoke lazy renderer loaders until renderBlock requests their format", async () => {
  let [mermaidLoads, markdownLoads] = [0, 0];
  const slots = loadSlots([
    {
      slot: "renderer",
      declaration: { slot: "renderer", version: "1.0.0", url: "/ui/markdown.js", formats: ["markdown"] },
      handler: {
        load: () => {
          markdownLoads += 1;
          return Promise.resolve((_fmt, src) => makeRendererEl("article", src, "rendered-md"));
        },
      },
    },
    {
      slot: "renderer",
      declaration: { slot: "renderer", version: "1.0.0", url: "/ui/38.js", formats: ["mermaid", "mermaid-sequence"] },
      handler: {
        load: () => {
          mermaidLoads += 1;
          return Promise.resolve((fmt, src) => makeRendererEl("div", `${fmt}:${src}`, "rendered-mermaid"));
        },
      },
    },
  ]);

  assert.deepEqual([markdownLoads, mermaidLoads], [0, 0]);
  const host = mountHost();
  try {
    host.append(slots.renderBlock("markdown", "Plain text without diagrams"));
    assert.equal(host.firstElementChild?.tagName, "PRE");
    await flushMicrotasks();
    assert.deepEqual([markdownLoads, mermaidLoads], [1, 0]);
    assert.ok(host.querySelector(".rendered-md"));
  } finally {
    host.remove();
  }
});

void test("lazy renderer deduplicates concurrent loads across formats and renders synchronously once cached", async () => {
  let loads = 0;
  let resolveLoader: ((fn: UiSlots["renderer"]) => void) | undefined;
  const slots = loadSlots([
    {
      slot: "renderer",
      declaration: { slot: "renderer", version: "1.0.0", url: "/ui/38.js", formats: ["mermaid", "mermaid-sequence"] },
      handler: {
        load: () => {
          loads += 1;
          return new Promise((resolve) => {
            resolveLoader = resolve;
          });
        },
      },
    },
  ]);

  const [first, second] = [mountHost(), mountHost()];
  try {
    first.append(slots.renderBlock("mermaid", "graph TD; A-->B;"));
    second.append(slots.renderBlock("mermaid-sequence", "{}"));
    assert.equal(loads, 1);
    assert.equal(first.firstElementChild?.tagName, "PRE");
    assert.equal(second.firstElementChild?.tagName, "PRE");

    resolveLoader?.((fmt, src) => makeRendererEl("div", `${fmt}:${src}`, "diagram-mermaid-browser"));
    await flushMicrotasks();

    assert.equal(first.querySelector(".diagram-mermaid-browser")?.textContent, "mermaid:graph TD; A-->B;");
    assert.equal(second.querySelector(".diagram-mermaid-browser")?.textContent, "mermaid-sequence:{}");

    const third = slots.renderBlock("mermaid", "graph LR; C-->D;");
    assert.equal(loads, 1);
    assert.equal(third.className, "diagram-mermaid-browser");
  } finally {
    first.remove();
    second.remove();
  }
});

void test("lazy renderer skips removed ancestor containers before import resolves without invoking renderer", async () => {
  let renderCalls = 0;
  let resolveLoader: ((fn: UiSlots["renderer"]) => void) | undefined;
  const slots = loadSlots([
    {
      slot: "renderer",
      declaration: { slot: "renderer", version: "1.0.0", url: "/ui/38.js", formats: ["mermaid"] },
      handler: {
        load: () =>
          new Promise((resolve) => {
            resolveLoader = resolve;
          }),
      },
    },
  ]);

  const article = mountHost("article");
  const placeholder = slots.renderBlock("mermaid", "graph TD; X-->Y;");
  article.append(placeholder);
  article.remove();
  assert.equal(placeholder.parentNode, article);
  assert.equal(placeholder.isConnected, false);

  resolveLoader?.((_fmt, src) => {
    renderCalls += 1;
    return makeRendererEl("div", src, "diagram-mermaid-browser");
  });
  await flushMicrotasks();
  assert.equal(renderCalls, 0);
  assert.equal(article.firstElementChild?.tagName, "PRE");
});

function startRetryServer(requests: string[]) {
  const loaderScript = workspaceLoaderScript([
    { slot: "renderer", version: "1.0.0", url: "/ui/38.js", formats: ["mermaid"] },
  ]);
  const js = { headers: { "content-type": "text/javascript; charset=utf-8" } };
  const routes: Record<string, () => Response> = {
    "/": () =>
      new Response('<!doctype html><script type="module" src="/workspace.js"></script>', {
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
    "/web.js": () =>
      new Response(
        `window.EventSource = class extends EventTarget { constructor() { super(); window.__events = this; } };
        export function deferReactComponent(_id, load) { return load; }
        export function boot(items) { window.__items = items; return { applyUpdate(items) { window.__updates = items; } }; }`,
        js,
      ),
    "/workspace.js": () => new Response(loaderScript, js),
  };
  return Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/ui/38.js") {
        requests.push(`${url.pathname}${url.search}`);
        return requests.length === 1
          ? new Response("unavailable", { status: 503 })
          : new Response('export default () => "rendered-after-retry";', js);
      }
      return routes[url.pathname]?.() ?? new Response("not found", { status: 404 });
    },
  });
}

void test("browser renderer retries a failed import and keeps hot reload lazy", { timeout: 60_000 }, async () => {
  const requests: string[] = [];
  const server = startRetryServer(requests);
  let page: Awaited<ReturnType<typeof launchCdpPage>> | undefined;
  try {
    page = await launchCdpPage();
    await page.navigate(server.url.href);
    await page.waitFor("Array.isArray(window.__items) && window.__items.length === 1");
    assert.deepEqual(requests, []);

    const firstOk = await page.evalJs<boolean>("window.__items[0].handler.load().then(() => true, () => false)");
    assert.equal(firstOk, false);
    const secondResult = await page.evalJs<string>("window.__items[0].handler.load().then((fn) => fn())");
    assert.equal(secondResult, "rendered-after-retry");
    assert.deepEqual(requests, ["/ui/38.js", "/ui/38.js?retry=1"]);

    await page.evalJs(`window.__events.dispatchEvent(new MessageEvent("ui-update", { data: JSON.stringify({
        changed: [{ slot: "renderer", version: "2.0.0", url: "/ui/38.js?rev=2", formats: ["mermaid"] }]
      }) }))`);
    await page.waitFor("window.__updates?.[0]?.declaration?.version === '2.0.0'");
    assert.equal(requests.length, 2);
    assert.equal(await page.evalJs("window.__updates[0].handler.load().then((fn) => fn())"), secondResult);
    assert.deepEqual(requests, ["/ui/38.js", "/ui/38.js?retry=1", "/ui/38.js?rev=2"]);
  } finally {
    await page?.close();
    await server.stop(true);
  }
});

function deferredComponentItems() {
  return Array.from({ length: 129 }, (_, index) => {
    const componentId = index === 0 ? "root" : `component-${String(index)}`;
    return {
      slot: "component",
      componentId,
      framework: "react",
      version: "1.0.0",
      url: `/ui/${componentId}.js`,
    } as const;
  });
}

function startDeferredComponentServer(requests: string[]) {
  const items = deferredComponentItems();
  const js = { headers: { "content-type": "text/javascript; charset=utf-8" } };
  const server = Bun.serve({
    port: 0,
    fetch(request) {
      const { pathname: path, search } = new URL(request.url);
      if (path === "/")
        return new Response('<script type="module" src="/workspace.js"></script>', {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      if (path === "/workspace.js")
        return workspaceModule(
          () => Promise.resolve(items),
          { rootComponentId: "root" },
          () => false,
          {},
          search,
        );
      if (path === "/web.js")
        return new Response(
          `
        export function deferReactComponent(_id, load) { let result; return () => result ??= load(); }
        window.EventSource = class extends EventTarget { constructor() { super(); window.events = this; } };
        export function boot(items) {
          window.items = items;
          return { applyUpdate(changed) { window.changed = changed; } };
        }
      `,
          js,
        );
      if (!path.startsWith("/ui/")) return new Response(null, { status: 404 });
      requests.push(path + search);
      if (search === "?v=invalid") return new Response("export default 42;", js);
      return new Response(`export default () => ${JSON.stringify(search || "loaded")};`, js);
    },
  });
  return { server, items };
}

async function sendComponentUpdate(page: Awaited<ReturnType<typeof launchCdpPage>>, url: string) {
  const changed = [{ ...deferredComponentItems()[1], url }];
  await page.evalJs(`{
    console.error = () => { window.invalidRejected = true; };
    window.events.dispatchEvent(new MessageEvent("ui-update", { data: ${JSON.stringify(JSON.stringify({ changed }))} }));
  }`);
}

void test(
  "source workspace keeps 128 React components lazy at boot, on SSE ready and on file update",
  { timeout: 60_000 },
  async () => {
    const requests: string[] = [];
    const { server, items } = startDeferredComponentServer(requests);
    let page: Awaited<ReturnType<typeof launchCdpPage>> | undefined;
    try {
      page = await launchCdpPage();
      await page.navigate(server.url.href);
      const script = await fetch(new URL("/workspace.js", server.url)).then((response) => response.text());
      await page.waitFor("window.items?.length === 129 && window.events");
      assert.deepEqual(requests, ["/ui/root.js"]);
      assert.match(script, /import \{ boot, deferReactComponent \}/);
      await page.evalJs(`window.events.dispatchEvent(new MessageEvent("ready", {
        data: ${JSON.stringify(JSON.stringify({ changed: items }))}
      }))`);
      assert.equal(await page.evalJs("window.items[1].render().then((render) => render())"), "loaded");
      assert.deepEqual(requests, ["/ui/root.js", "/ui/component-1.js"]);
      assert.equal(await page.evalJs("window.changed"), undefined);

      await sendComponentUpdate(page, "/ui/component-1.js?v=invalid");
      await page.waitFor("window.invalidRejected || window.changed");
      assert.equal(await page.evalJs("window.changed"), undefined);
      assert.equal(await page.evalJs("window.items[1].render().then((render) => render())"), "loaded");

      const changed = { ...items[1], url: "/ui/component-1.js?v=edited" };
      await sendComponentUpdate(page, changed.url);
      await page.waitFor("window.changed?.[0]?.url.endsWith('?v=edited')");
      assert.equal(await page.evalJs("window.changed[0].render().then((render) => render())"), "?v=edited");
      assert.deepEqual(requests, [
        "/ui/root.js",
        "/ui/component-1.js",
        "/ui/component-1.js?v=invalid",
        "/ui/component-1.js?v=edited",
      ]);
    } finally {
      await page?.close();
      await server.stop(true);
    }
  },
);
