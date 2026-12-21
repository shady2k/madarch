import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { UiContribution } from "../packages/contracts/ui/src/index.ts";
import { buildPrebuiltUiAssets } from "../plugins/interface/web/src/build-prebuilt.ts";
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
    compA: path.join(dir, "comp-a.ts"),
    compB: path.join(dir, "comp-b.ts"),
    compA2: path.join(dir, "comp-a-v2.ts"),
  };
  fs.writeFileSync(files.shell, "export const ok = true;\n");
  fs.writeFileSync(files.compA, 'export default () => "<div class=\\"text-sm\\">COMP_A_V1</div>";\n');
  fs.writeFileSync(files.compB, 'export default () => "COMP_B_V1";\n');
  fs.writeFileSync(files.compA2, 'export default () => "<div class=\\"text-lg\\">COMP_A_V2</div>";\n');
  return files;
}

function findComp(list: readonly UiContribution[], id: string): UiContribution {
  const found = list.find((item) => item.componentId === id);
  assert.ok(found, `missing component ${id}`);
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

function startSseServer(ui: ReturnType<typeof uiAssets>) {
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
      };
      return handler(host, assets, ops, parsed.origin, ui)(req);
    },
  });
}

void test("prebuilt cache invalidates only changed module, updates ?v= hash, and refreshes CSS", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-hot-prebuilt-"));
  try {
    const files = writeModuleFiles(dir);
    let slots = [
      compSlot("ui.a", "ui.a", files.compA),
      compSlot("ui.b", "ui.b", files.compB),
      themeSlot(".v1 { color: red; }"),
    ];
    const prebuilt = await buildPrebuiltUiAssets(slots, { shellEntry: files.shell });
    const ui = uiAssets(() => slots, [], prebuilt, 0);
    const [a1, b1] = [findComp(ui.list(), "ui.a"), findComp(ui.list(), "ui.b")];
    assert.match(a1.url, /^\/ui\/0\.js\?v=[0-9a-f]{12}$/);
    const [blobA1, blobB1] = [await ui.asset(a1.url), await ui.asset(b1.url)];
    assert.match((await blobA1?.text()) ?? "", /COMP_A_V1/);

    slots = [compSlot("ui.a", "ui.a", files.compA2, "1.0.1"), slots[1] as UiSlotValue, slots[2] as UiSlotValue];
    const [a2, b2] = [findComp(ui.list(), "ui.a"), findComp(ui.list(), "ui.b")];
    assert.notEqual(a2.url, a1.url);
    assert.equal(b2.url, b1.url);
    assert.match((await (await ui.asset(a2.url))?.text()) ?? "", /COMP_A_V2/);
    assert.equal(await ui.asset(b2.url), blobB1);
    assert.match(await (await ui.css()).text(), /\.text-lg\s*\{/);

    fs.writeFileSync(files.compA2, 'export default () => "COMP_A_V3_REPLACED";\n');
    slots = [compSlot("ui.a", "ui.a", files.compA2, "1.0.1"), slots[1] as UiSlotValue, slots[2] as UiSlotValue];
    const a3 = findComp(ui.list(), "ui.a");
    assert.notEqual(a3.url, a2.url);
    assert.match((await (await ui.asset(a3.url))?.text()) ?? "", /COMP_A_V3_REPLACED/);
    ui.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test("SSE /api/ui/events delivers module and theme updates to connected subscribers", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-hot-sse-"));
  const files = writeModuleFiles(dir);
  let slots = [compSlot("ui.a", "ui.a", files.compA), themeSlot(".a { color: red; }")];
  const ui = uiAssets(() => slots, [], undefined, 30);
  const server = startSseServer(ui);
  const abort = new AbortController();
  try {
    const res = await fetch(`http://127.0.0.1:${String(server.port)}/api/ui/events`, { signal: abort.signal });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /text\/event-stream/);
    assert.match(res.headers.get("content-security-policy") ?? "", /connect-src 'self'/);
    assert.ok(res.body);
    const reader = res.body.getReader();
    assert.match(await readSseUntil(reader, (b) => b.includes("event: ready")), /event: ready/);
    slots = [compSlot("ui.a", "ui.a", files.compA2, "1.0.1"), themeSlot(".b { color: blue; }", "1.0.1")];
    const updateChunk = await readSseUntil(reader, (b) => b.includes("event: ui-update"));
    const dataLine = updateChunk.split("\n").find((l) => l.startsWith("data: ") && l.includes("ui.a"));
    assert.ok(dataLine);
    const payload = JSON.parse(dataLine.slice(6)) as {
      changed: { url: string; componentId?: string }[];
      themeUrl?: string;
    };
    const changed = payload.changed[0];
    assert.ok(changed);
    assert.equal(changed.componentId, "ui.a");
    assert.match(changed.url, /^\/ui\/0\.js\?v=[0-9a-f]{12}$/);
    assert.match(payload.themeUrl ?? "", /^\/web\.css\?v=[0-9a-f]{12}$/);
  } finally {
    abort.abort();
    ui.close();
    await server.stop(true);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
