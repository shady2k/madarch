import { uiAssets } from "../plugins/interface/web/src/ui-assets.ts";
import { createService } from "../plugins/auth/local/src/service.ts";
import { MemoryStore } from "./oauth-fixture.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import {
  chooseEncoding,
  finalizeHttpResponse,
  IMMUTABLE_CACHE,
  REVALIDATE_CACHE,
} from "../plugins/interface/web/src/http-cache.ts";
import { launchCdpPage } from "./ui-browser-cdp.test.ts";
import { UI_HOST_PROTOCOL } from "../plugins/interface/web/src/live-reload-script.ts";
import { handler } from "../plugins/interface/web/src/http.ts";
import type { Auth } from "../packages/contracts/auth/src/index.ts";
import type { Operations } from "../packages/contracts/operations/src/index.ts";

const request = (path: string, headers: Record<string, string> = {}) =>
  new Request(`http://127.0.0.1${path}`, { headers });

void test("prefers brotli and honours encoding quality values", () => {
  assert.equal(chooseEncoding(null), undefined);
  assert.equal(chooseEncoding("gzip, br"), "br");
  assert.equal(chooseEncoding("gzip, br;q=0.5"), "gzip");
  assert.equal(chooseEncoding("br;q=0, gzip;q=0"), undefined);
  assert.equal(chooseEncoding("identity"), undefined);
});

void test("compresses revalidated responses and answers matching ETags with 304", async () => {
  const body = `<!doctype html>${"x".repeat(1024)}`;
  const response = () =>
    new Response(body, {
      headers: { "content-type": "text/html; charset=utf-8", "cache-control": REVALIDATE_CACHE },
    });
  const encoded = await finalizeHttpResponse(request("/", { "accept-encoding": "gzip, br" }), response());
  assert.equal(encoded.headers.get("content-encoding"), "br");
  assert.equal(encoded.headers.get("cache-control"), REVALIDATE_CACHE);
  assert.equal(encoded.headers.get("vary"), "Accept-Encoding");
  const etag = encoded.headers.get("etag");
  assert.ok(etag);
  assert.equal(brotliDecompressSync(new Uint8Array(await encoded.arrayBuffer())).toString(), body);

  const notModified = await finalizeHttpResponse(request("/", { "if-none-match": etag }), response());
  assert.equal(notModified.status, 304);
  assert.equal(await notModified.text(), "");
  assert.equal(notModified.headers.get("etag"), etag);
  assert.equal(notModified.headers.get("content-type"), null);
});

void test("uses gzip when preferred and keeps immutable cache headers", async () => {
  const body = `export default ${JSON.stringify("y".repeat(1024))};`;
  const response = new Response(body, {
    headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": IMMUTABLE_CACHE },
  });
  const encoded = await finalizeHttpResponse(request("/ui/example.js?v=abc", { "accept-encoding": "gzip" }), response);
  assert.equal(encoded.headers.get("content-encoding"), "gzip");
  assert.equal(encoded.headers.get("cache-control"), IMMUTABLE_CACHE);
  assert.equal(encoded.headers.get("etag"), null);
  assert.equal(gunzipSync(new Uint8Array(await encoded.arrayBuffer())).toString(), body);
});

void test("does not compress event streams", async () => {
  const body = "event: ready\ndata: {}\n\n";
  const response = new Response(body, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-store" },
  });
  const result = await finalizeHttpResponse(request("/api/ui/events", { "accept-encoding": "br" }), response);
  assert.equal(result.headers.get("content-encoding"), null);
  assert.equal(await result.text(), body);
});

void test("passes through open SSE streams with no-cache, no-store without buffering", async () => {
  const encoder = new TextEncoder();
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
      c.enqueue(encoder.encode("event: ready\ndata: {}\n\n"));
    },
  });
  const response = new Response(stream, {
    headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-store" },
  });
  const result = await finalizeHttpResponse(request("/api/ui/events?host=2", { "accept-encoding": "br" }), response);
  assert.equal(result.headers.get("content-encoding"), null);
  assert.equal(result.headers.get("etag"), null);
  const reader = result.body?.getReader();
  assert.ok(reader);
  const first = await reader.read();
  assert.equal(new TextDecoder().decode(first.value), "event: ready\ndata: {}\n\n");
  controller?.close();
  await reader.cancel();
});

const decode = async (response: Response, encoding: string | null) => {
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (encoding === "br") return brotliDecompressSync(bytes).toString();
  if (encoding === "gzip") return gunzipSync(bytes).toString();
  return new TextDecoder().decode(bytes);
};

const origin = "http://127.0.0.1:17826";
const css = new Blob(["body {}"], { type: "text/css; charset=utf-8" });
const module = new Blob(["export default () => null;\n"], { type: "text/javascript; charset=utf-8" });
const assets: Parameters<typeof handler>[1] = {
  javascript: new Blob(["console.log('shell');"], { type: "text/javascript; charset=utf-8" }),
  html: new Blob(['<!doctype html><script type="module" src="/workspace.js"></script>'], {
    type: "text/html; charset=utf-8",
  }),
  platform: new Map(),
};

const fixtureAuth: Auth = {
  ...createService(new MemoryStore()),
  authenticate: (secret: string) =>
    Promise.resolve(
      secret === "fixture"
        ? {
            principalId: "tester",
            grantId: "fixture",
            workspaceId: null,
            actions: [],
            types: [],
            expiresAt: "2999-01-01",
          }
        : undefined,
    ),
};

const fixtureOperations: Operations = {
  list: () => [],
  describe: () => undefined,
  invoke: () => Promise.resolve(null),
  forWeb: () => fixtureOperations,
};

function webHandler(buildSha?: string, base = origin, testAssets = assets, plugin = module) {
  const host: Parameters<typeof handler>[0] = {
    health: () => ({ live: true, ready: true }),
    plugins: () => [],
    port: 17826,
    origin: base,
    ownerScope: () => ({ workspaceId: "workspace", revision: "1", ownerId: "tester" }),
    ...(buildSha && { buildSha }),
  };
  const ui: Parameters<typeof handler>[4] = {
    ...uiAssets(() => []),
    list: () => [
      { slot: "component", version: "1.0.0", componentId: "test.component", url: "/ui/component.js?v=hash" },
    ],
    workspaceItems: () =>
      Promise.resolve([{ slot: "renderer", version: "1.0.0", formats: ["example"], url: "/ui/component.js?v=hash" }]),
    css: () => Promise.resolve(css),
    readAsset: (path: string) =>
      Promise.resolve(
        path.startsWith("/ui/component.js")
          ? { blob: plugin, immutable: false }
          : path.endsWith(".woff2")
            ? { blob: new Blob(["font"], { type: "font/woff2" }), immutable: true }
            : undefined,
      ),
  };
  const handle = handler(
    host,
    testAssets,
    fixtureOperations,
    base,
    ui,
    () => false,
    undefined,
    undefined,
    () => fixtureAuth,
  );
  return (path: string, headers: Record<string, string> = {}) =>
    handle(new Request(`${base}${path}`, { headers: { host: new URL(base).host, ...headers } }));
}

void test("handler revalidates html and workspace.js with ETag and 304", async () => {
  const call = webHandler();
  const html = await call("/", { "accept-encoding": "gzip, br" });
  assert.equal(html.status, 200);
  assert.equal(html.headers.get("cache-control"), REVALIDATE_CACHE);
  assert.equal(html.headers.get("content-encoding"), "br");
  assert.equal(html.headers.get("vary"), "Accept-Encoding");
  const etag = html.headers.get("etag");
  assert.ok(etag);
  assert.match(await decode(html, "br"), /workspace\.js/);

  const revalidated = await call("/", { "if-none-match": etag });
  assert.equal(revalidated.status, 304);
  assert.equal(revalidated.headers.get("etag"), etag);
  assert.equal(await revalidated.text(), "");

  const workspace = await call("/workspace.js", { "accept-encoding": "gzip" });
  assert.equal(workspace.status, 200);
  assert.equal(workspace.headers.get("cache-control"), REVALIDATE_CACHE);
  assert.equal(workspace.headers.get("content-encoding"), "gzip");
  assert.match(await decode(workspace, "gzip"), /import \{ boot, deferReactComponent \}/);
});

void test("handler revalidates versioned UI modules and compresses css and ui listing", async () => {
  const call = webHandler();
  const mutableCss = await call("/web.css", { "accept-encoding": "br" });
  assert.equal(mutableCss.headers.get("cache-control"), REVALIDATE_CACHE);
  assert.equal(mutableCss.headers.get("content-encoding"), "br");
  assert.equal(await decode(mutableCss, "br"), "body {}");

  const devCss = await call("/web.css?v=hash", { "accept-encoding": "br" });
  assert.equal(devCss.headers.get("cache-control"), REVALIDATE_CACHE);
  assert.equal(devCss.headers.get("content-encoding"), "br");

  const versionedModule = await call("/ui/component.js?v=hash", { "accept-encoding": "br" });
  assert.equal(versionedModule.headers.get("cache-control"), REVALIDATE_CACHE);
  assert.equal(versionedModule.headers.get("content-encoding"), "br");
  assert.match(await decode(versionedModule, "br"), /export default/);

  const font = await call("/ui/theme/GeistMonoVariable.woff2");
  assert.equal(font.headers.get("cache-control"), IMMUTABLE_CACHE);

  const listing = await call("/api/ui", { "accept-encoding": "br" });
  assert.equal(listing.headers.get("cache-control"), "no-store");
  assert.equal(listing.headers.get("content-encoding"), "br");
  assert.match(await decode(listing, "br"), /"url":"\/ui\/component\.js\?v=hash"/);
});

void test("a stale shell cannot load plugin JavaScript from a newer build", async () => {
  const old = webHandler("1234567890abcdef");
  const next = webHandler("fedcba0987654321");
  const html = await (await old("/")).text();
  const workspaceUrl = html.match(/src="(\/workspace\.js[^"]*)"/)?.[1];
  assert.equal(workspaceUrl, "/workspace.js?build=1234567890abcdef");
  assert.match(await (await old(workspaceUrl)).text(), /import \{ boot, deferReactComponent \}/);
  assert.match(await (await next(workspaceUrl)).text(), /location\.reload/);

  const pluginUrl = "/ui/component.js?v=hash&retry=1&build=1234567890abcdef";
  assert.equal(await (await old(pluginUrl)).text(), await module.text());
  const stale = await next(pluginUrl);
  assert.equal(stale.headers.get("cache-control"), "no-store");
  assert.match(await stale.text(), /location\.reload/);

  const stream = await next(`/api/ui/events?host=${UI_HOST_PROTOCOL}&build=1234567890abcdef`, {
    accept: "text/event-stream",
    cookie: "madarch_session=fixture",
  });
  assert.match(await stream.text(), /event: workspace-reload/);
});

function startRevisionServer(oldBuild: string, newBuild: string) {
  const browserAssets = {
    ...assets,
    javascript: new Blob(
      [
        `export const deferReactComponent = (_id, load) => load;
       export function boot(items) { window.loadPlugin = () => items[0].handler.load(); }`,
      ],
      { type: "text/javascript; charset=utf-8" },
    ),
  };
  const newPlugin = new Blob(
    [
      'sessionStorage.setItem("loadedIn", new URL(document.scripts[0].src).searchParams.get("build") ?? "unpinned"); export default () => null;',
    ],
    { type: "text/javascript; charset=utf-8" },
  );
  let active: ReturnType<typeof webHandler>;
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      const url = new URL(request.url);
      return active(`${url.pathname}${url.search}`, Object.fromEntries(request.headers));
    },
  });
  active = webHandler(oldBuild, server.url.origin, browserAssets);
  return {
    server,
    deploy: () => {
      active = webHandler(newBuild, server.url.origin, browserAssets, newPlugin);
    },
  };
}

void test("a Chromium tab reloads instead of evaluating a newer lazy plugin", { timeout: 60_000 }, async () => {
  const newBuild = "fedcba0987654321";
  const { server, deploy } = startRevisionServer("1234567890abcdef", newBuild);
  let page: Awaited<ReturnType<typeof launchCdpPage>> | undefined;
  try {
    page = await launchCdpPage();
    await page.navigate(`${server.url.origin}/#catalog`);
    await page.waitFor('typeof window.loadPlugin === "function"');
    deploy();
    await page.evalJs("void window.loadPlugin()");
    await page.waitFor(
      `sessionStorage.getItem("loadedIn") !== null || (document.scripts[0]?.src.endsWith("build=${newBuild}") && typeof window.loadPlugin === "function")`,
    );
    assert.equal(await page.evalJs('sessionStorage.getItem("loadedIn")'), null);
    assert.equal(await page.evalJs("location.hash"), "#catalog");
    await page.evalJs("window.loadPlugin()");
    assert.equal(await page.evalJs('sessionStorage.getItem("loadedIn")'), newBuild);
  } finally {
    await page?.close();
    await server.stop(true);
  }
});
