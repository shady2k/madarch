import { uiInputStamp } from "../apps/madarch/src/web-input-stamp.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { UiContribution } from "../packages/contracts/ui/src/index.ts";
import { buildPrebuiltUiAssets } from "../plugins/interface/web/src/build-prebuilt.ts";
import { IMMUTABLE_CACHE, REVALIDATE_CACHE } from "../plugins/interface/web/src/http-cache.ts";
import { handler, type Assets, type WebHost } from "../plugins/interface/web/src/http.ts";
import type { UiSlotValue } from "../plugins/interface/web/src/prebuilt-assets.ts";
import { uiAssets } from "../plugins/interface/web/src/ui-assets.ts";

const compSlot = (owner: string, id: string, entry: string, version = "1.0.0"): UiSlotValue => ({
  owner,
  value: { slot: "component", version, componentId: id, entry },
});
const themeSlot = (css: string, version = "1.0.0"): UiSlotValue => ({
  owner: "ui.theme",
  value: { slot: "theme", version, themeId: "t", css },
});

function writeModuleFiles(dir: string) {
  const files = {
    shell: path.join(dir, "shell.ts"),
    helper: path.join(dir, "helper.ts"),
    compA: path.join(dir, "comp-a.ts"),
    compB: path.join(dir, "comp-b.ts"),
    compA2: path.join(dir, "comp-a-v2.ts"),
  };
  fs.writeFileSync(files.shell, "export const ok = true;\n");
  fs.writeFileSync(files.helper, 'export const label = "HELPER_V1";\n');
  fs.writeFileSync(
    files.compA,
    'import { label } from "./helper.ts";\nexport default () => `<div class="text-sm">${label}</div>`;\n',
  );
  fs.writeFileSync(files.compB, 'export default () => "COMP_B_V1";\n');
  fs.writeFileSync(files.compA2, 'export default () => "<div class=\\"text-lg\\">COMP_A_V2</div>";\n');
  return files;
}

function findComp(list: readonly UiContribution[], id: string) {
  const found = list.find((item) => item.slot === "component" && item.componentId === id);
  assert.ok(found?.slot === "component", `missing component ${id}`);
  return found;
}

async function readSseUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  predicate: (buf: string) => boolean,
): Promise<string> {
  const decoder = new TextDecoder();
  let buf = "";
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const chunk = await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => {
        setTimeout(() => {
          reject(new Error("SSE timeout"));
        }, 3000);
      }),
    ]);
    if (chunk.done) break;
    buf += decoder.decode(chunk.value, { stream: true });
    if (predicate(buf)) return buf;
  }
  return buf;
}

function startSseServer(ui: ReturnType<typeof uiAssets>, prebuilt?: WebHost["prebuilt"]) {
  const assets: Assets = {
    javascript: new Blob([""], { type: "text/javascript" }),
    html: new Blob(["<html></html>"], { type: "text/html" }),
    platform: new Map(),
  };
  const ops = { list: () => [], describe: () => undefined, invoke: () => Promise.reject(new Error("none")) };
  return Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req) => {
      const parsed = new URL(req.url);
      const host: WebHost = {
        health: () => ({ live: true, ready: true }),
        plugins: () => [],
        port: Number(parsed.port),
        ...(prebuilt ? { prebuilt } : {}),
      };
      return handler(host, assets, ops, parsed.origin, ui)(req);
    },
  });
}

async function coldModule(slot: UiSlotValue, etag?: string) {
  const ui = uiAssets(() => [slot]);
  const server = startSseServer(ui);
  try {
    const list = await fetch(new URL("/api/ui", server.url));
    const { url } = findComp((await list.json()) as UiContribution[], "ui.a");
    const response = await fetch(new URL(url, server.url), {
      headers: etag ? { "if-none-match": etag } : {},
    });
    return {
      url,
      status: response.status,
      cache: response.headers.get("cache-control"),
      etag: response.headers.get("etag"),
      body: await response.text(),
    };
  } finally {
    await server.stop(true);
    ui.close();
  }
}

void test("a cold server revalidates a UI bundle after an imported file changes", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-ui-cache-"));
  try {
    const files = writeModuleFiles(dir);
    const slot = compSlot("ui.a", "ui.a", files.compA);
    const first = await coldModule(slot);
    assert.equal(first.cache, "no-cache");
    assert.match(first.url, /\?v=revalidate-/);
    assert.match(first.body, /HELPER_V1/);
    assert.ok(first.etag);
    assert.equal((await coldModule(slot, first.etag)).status, 304);

    fs.writeFileSync(files.helper, 'export const label = "HELPER_V2_IMPORTED";\n');
    const second = await coldModule(slot, first.etag);
    assert.equal(second.url, first.url);
    assert.equal(second.status, 200);
    assert.ok(second.etag);
    assert.notEqual(second.etag, first.etag);
    assert.match(second.body, /HELPER_V2_IMPORTED/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function assertFirstServeInvalidates(
  files: ReturnType<typeof writeModuleFiles>,
  slotB: UiSlotValue,
  theme: UiSlotValue,
  prebuilt: Awaited<ReturnType<typeof buildPrebuiltUiAssets>>,
) {
  const replaced = uiAssets(
    () => [compSlot("ui.a", "ui.a", files.compA2, "1.0.1"), slotB, theme],
    [],
    prebuilt,
    uiInputStamp,
  );
  const firstA = findComp(replaced.list(), "ui.a");
  assert.match((await (await replaced.asset(firstA.url))?.text()) ?? "", /COMP_A_V2/);
  replaced.close();
}

void test("prebuilt invalidates on first-serve mismatch, disk/import edits with same slot object, and preserves unchanged blobs", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-hot-prebuilt-"));
  try {
    const files = writeModuleFiles(dir);
    const slotA = compSlot("ui.a", "ui.a", files.compA);
    const slotB = compSlot("ui.b", "ui.b", files.compB);
    const theme = themeSlot(".v1 { color: red; }");
    const prebuilt = await buildPrebuiltUiAssets([slotA, slotB, theme], { shellEntry: files.shell });
    await assertFirstServeInvalidates(files, slotB, theme, prebuilt);

    const slots = [slotA, slotB, theme];
    const ui = uiAssets(() => slots, [], prebuilt, uiInputStamp);
    const [a1, b1] = [findComp(ui.list(), "ui.a"), findComp(ui.list(), "ui.b")];
    assert.match(a1.url, /^\/ui\/[0-9a-f]{12}\.js\?v=revalidate-[0-9a-f]{12}$/);
    const blobB1 = await ui.asset(b1.url);
    assert.match((await (await ui.asset(a1.url))?.text()) ?? "", /HELPER_V1/);

    fs.writeFileSync(files.helper, 'export const label = "HELPER_V2_IMPORTED";\n');
    const ev = await ui.check();
    assert.ok(ev && ev.changed.some((c) => c.componentId === "ui.a"));
    const [a2, b2] = [findComp(ui.list(), "ui.a"), findComp(ui.list(), "ui.b")];
    assert.notEqual(a2.url, a1.url);
    assert.equal(b2.url, b1.url);
    assert.match((await (await ui.asset(a2.url))?.text()) ?? "", /HELPER_V2_IMPORTED/);
    assert.equal(await ui.asset(b2.url), blobB1);
    ui.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test("SSE ready carries full snapshot and JS-only edit with unchanged theme emits new themeUrl with new Tailwind class", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-hot-sse-"));
  const files = writeModuleFiles(dir);
  const slots = [compSlot("ui.a", "ui.a", files.compA), themeSlot(".a { color: red; }")];
  const ui = uiAssets(() => slots, [], undefined, uiInputStamp);
  const server = startSseServer(ui);
  const abort = new AbortController();
  try {
    const res = await fetch(`http://127.0.0.1:${String(server.port)}/api/ui/events`, { signal: abort.signal });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /text\/event-stream/);
    assert.match(res.headers.get("content-security-policy") ?? "", /connect-src 'self'/);
    assert.ok(res.body);
    const reader = res.body.getReader();
    const readyChunk = await readSseUntil(reader, (b) => b.includes("event: ready") && b.includes("\n\n"));
    const readyLine = readyChunk.split("\n").find((l) => l.startsWith("data: "));
    assert.ok(readyLine);
    const readyData = JSON.parse(readyLine.slice(6)) as { changed: UiContribution[]; themeUrl?: string };
    assert.equal(readyData.changed[0]?.componentId, "ui.a");
    assert.match(readyData.themeUrl ?? "", /^\/web\.css\?v=[0-9a-f]{12}$/);

    // Edit ONLY JS on disk (theme stays completely unchanged) adding text-lg.
    fs.writeFileSync(files.compA, 'export default () => "<div class=\\"text-lg\\">JS_ONLY_V2</div>";\n');
    const updateChunk = await readSseUntil(reader, (b) => b.includes("event: ui-update"));
    const dataLine = updateChunk.split("\n").find((l) => l.startsWith("data: ") && l.includes("ui.a"));
    assert.ok(dataLine);
    const payload = JSON.parse(dataLine.slice(6)) as { changed: UiContribution[]; themeUrl?: string };
    assert.equal(payload.changed[0]?.componentId, "ui.a");
    assert.ok(payload.themeUrl && payload.themeUrl !== readyData.themeUrl);
    const cssRes = await fetch(`http://127.0.0.1:${String(server.port)}${payload.themeUrl}`);
    assert.match(await cssRes.text(), /\.text-lg\s*\{/);
  } finally {
    abort.abort();
    ui.close();
    await server.stop(true);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test("stable URLs on slot removal, O(1) workspaceItems read, and shared entry bundle cache reuse", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-hot-urls-"));
  try {
    const files = writeModuleFiles(dir);
    let reads = 0;
    let slots = [
      compSlot("ui.a", "ui.a", files.compA),
      compSlot("ui.b", "ui.b", files.compB),
      compSlot("ui.c", "ui.c", files.compB),
    ];
    const ui = uiAssets(() => {
      reads += 1;
      return slots;
    });
    const ws = await ui.workspaceItems();
    assert.equal(reads, 1);
    const [a, b, c] = [findComp(ws, "ui.a"), findComp(ws, "ui.b"), findComp(ws, "ui.c")];
    // Shared entry between ui.b and ui.c reuses the exact same Blob without thrashing.
    assert.equal(await ui.asset(b.url), await ui.asset(c.url));
    // Removing slot 0 must not shift ui.b's URL or serve ui.b on ui.a's old URL.
    slots = [slots[1] as UiSlotValue, slots[2] as UiSlotValue];
    assert.equal(await ui.asset(a.url), undefined);
    assert.equal(findComp(ui.list(), "ui.b").url, b.url);
    ui.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test("idle UI refreshes reuse bundles and an imported edit rebuilds only its dependent entry", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-idle-bundles-"));
  const files = writeModuleFiles(dir);
  const slots = [compSlot("ui.a", "ui.a", files.compA), compSlot("ui.b", "ui.b", files.compB)];
  const ui = uiAssets(() => slots, [], undefined, uiInputStamp);
  const build = Bun.build;
  const built: string[] = [];
  Bun.build = (async (config) => {
    built.push(...config.entrypoints);
    return build(config);
  }) as typeof Bun.build;
  try {
    await ui.prepare();
    assert.deepEqual(built.sort(), [files.compA, files.compB]);
    built.length = 0;
    for (let tick = 0; tick < 3; tick++) assert.equal(await ui.check(), undefined);
    assert.deepEqual(built, []);
    fs.writeFileSync(files.helper, 'export const label = "IMPORTED_EDIT";\n');
    assert.equal((await ui.check())?.changed[0]?.componentId, "ui.a");
    assert.deepEqual(built, [files.compA]);
    assert.match((await (await ui.asset(findComp(ui.list(), "ui.a").url))?.text()) ?? "", /IMPORTED_EDIT/);
  } finally {
    Bun.build = build;
    ui.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function getPrebuiltResponses(
  files: ReturnType<typeof writeModuleFiles>,
  slot: UiSlotValue,
  color: string,
  staleModule?: string,
  staleCss?: string,
) {
  const slots = [slot, themeSlot(`.v1 { color: ${color}; }`)];
  const prebuilt = await buildPrebuiltUiAssets(slots, { shellEntry: files.shell });
  const ui = uiAssets(() => slots, [], prebuilt);
  const server = startSseServer(ui, prebuilt);
  const call = (p: string, options?: RequestInit) => fetch(new URL(p, server.url), options);
  try {
    const url = findComp(ui.list(), "ui.a").url;
    assert.match(url, /\?v=[0-9a-f]{12}$/);
    const js = await call(url, { headers: { "if-none-match": "*" } });
    assert.equal(js.status, 200);
    assert.equal(js.headers.get("cache-control"), IMMUTABLE_CACHE);
    const changed = await call(staleModule ?? url.replace(/v=.+$/, "v=invalid"));
    assert.equal(changed.headers.get("cache-control"), REVALIDATE_CACHE);
    const redirect = await call(staleCss ?? "/web.css", { redirect: "manual" });
    assert.equal(redirect.status, 307);
    assert.equal(redirect.headers.get("cache-control"), "no-store");
    const cssUrl = redirect.headers.get("location");
    assert.ok(cssUrl);
    const css = await call(cssUrl);
    assert.equal(css.headers.get("cache-control"), IMMUTABLE_CACHE);
    assert.match(await css.text(), new RegExp(`color: ${color}`));
    return { url, cssUrl, body: await js.text() };
  } finally {
    await server.stop(true);
    ui.close();
  }
}

void test("prebuilt HTTP caches only matching content versions and changes URLs after a rebuild", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-ui-immutable-"));
  try {
    const files = writeModuleFiles(dir);
    const slot = compSlot("ui.a", "ui.a", files.compA);
    const before = await getPrebuiltResponses(files, slot, "red");
    fs.writeFileSync(files.helper, 'export const label = "HELPER_V2_IMPORTED";\n');
    const after = await getPrebuiltResponses(files, slot, "blue", before.url, before.cssUrl);
    assert.notEqual(after.url, before.url);
    assert.notEqual(after.cssUrl, before.cssUrl);
    assert.match(after.body, /HELPER_V2_IMPORTED/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
