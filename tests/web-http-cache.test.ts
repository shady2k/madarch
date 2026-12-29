import { test } from "node:test";
import assert from "node:assert/strict";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import {
  chooseEncoding,
  finalizeHttpResponse,
  IMMUTABLE_CACHE,
  REVALIDATE_CACHE,
} from "../plugins/interface/web/src/http-cache.ts";
import { handler } from "../plugins/interface/web/src/http.ts";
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

function webHandler() {
  const host: Parameters<typeof handler>[0] = {
    health: () => ({ live: true, ready: true }),
    plugins: () => [],
    port: 17826,
    origin,
  };
  const ui = {
    list: () => [
      { slot: "component", version: "1.0.0", componentId: "test.component", url: "/ui/component.js?v=hash" },
    ],
    workspaceItems: () => Promise.resolve([]),
    css: () => Promise.resolve(css),
    readAsset: (path: string) =>
      Promise.resolve(
        path.startsWith("/ui/component.js")
          ? { blob: module, immutable: false }
          : path.endsWith(".woff2")
            ? { blob: new Blob(["font"], { type: "font/woff2" }), immutable: true }
            : undefined,
      ),
  } as unknown as Parameters<typeof handler>[4];
  const operations = {
    list: () => [],
    describe: () => undefined,
    invoke: () => Promise.resolve(null),
  } as unknown as Operations;
  const handle = handler(host, assets, operations, origin, ui, () => false);
  return (path: string, headers: Record<string, string> = {}) =>
    handle(new Request(`${origin}${path}`, { headers: { host: "127.0.0.1:17826", ...headers } }));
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
  assert.match(await decode(workspace, "gzip"), /import \{ boot \}/);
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
