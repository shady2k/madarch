import { uiInputStamp } from "../apps/madarch/src/web-input-stamp.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { UiContribution } from "../packages/contracts/ui/src/index.ts";
import { buildPrebuiltUiAssets, type UiUpdateEvent } from "../plugins/interface/web/src/build-prebuilt.ts";
import type { UiSlotValue } from "../plugins/interface/web/src/prebuilt-assets.ts";
import { uiAssets } from "../plugins/interface/web/src/ui-assets.ts";
import { createUiEventsResponse } from "../plugins/interface/web/src/workspace-loader.ts";

const compSlot = (owner: string, id: string, entry: string, version = "1.0.0"): UiSlotValue => ({
  owner,
  value: { slot: "component", version, componentId: id, entry },
});
const themeSlot = (css: string): UiSlotValue => ({
  owner: "ui.theme",
  value: { slot: "theme", version: "1.0.0", themeId: "t", css },
});
const emptyEv: UiUpdateEvent = { revision: 0, changed: [], removed: [] };
const req = (signal?: AbortSignal) => new Request("http://127.0.0.1/api/ui/events", signal ? { signal } : undefined);
const deferred = () => {
  let resolve!: () => void;
  return { promise: new Promise<void>((r) => (resolve = r)), resolve };
};

const eventBlock = (buf: string, event: string) =>
  buf
    .split("\n\n")
    .slice(0, -1)
    .find((b) => b.includes(`event: ${event}\n`));

function sseStream(reader: ReadableStreamDefaultReader<Uint8Array>) {
  const dec = new TextDecoder();
  let buf = "";
  return async (event: string) => {
    const deadline = Date.now() + 5000;
    while (!eventBlock(buf, event) && Date.now() < deadline) {
      const chunk = await Promise.race([
        reader.read(),
        new Promise<never>((_, rej) => {
          setTimeout(() => {
            rej(new Error(`SSE timeout waiting for ${event}`));
          }, 3000);
        }),
      ]);
      if (chunk.done) break;
      buf += dec.decode(chunk.value, { stream: true });
    }
    const block = eventBlock(buf, event);
    assert.ok(block, `missing SSE event ${event} in ${buf}`);
    const line = block.split("\n").find((l) => l.startsWith("data: "));
    assert.ok(line, `missing data line for ${event}`);
    return JSON.parse(line.slice(6)) as { revision: number; changed: UiContribution[]; themeUrl?: string };
  };
}

type WarmState = { ready: boolean; edited: boolean; bBuilt: boolean; bBuiltAtReady: boolean };
function stubBuild(a: string, b: string, onStartA: () => void, gateA: Promise<void>, st: WarmState) {
  const orig = Bun.build.bind(Bun);
  let aFirst = true;
  Bun.build = (async (opts) => {
    const entry = opts.entrypoints[0];
    if (entry === a && aFirst) {
      aFirst = false;
      onStartA();
      await gateA;
    }
    if (entry === b) {
      if (st.ready && !st.edited) {
        st.edited = true;
        fs.writeFileSync(b, 'export default () => "B_V2";\n');
      }
      st.bBuilt = true;
    }
    return orig(opts);
  }) as typeof Bun.build;
  return () => {
    Bun.build = orig;
  };
}

function setupWarmRace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-hot-warm-race-"));
  const [compA, compB] = [path.join(dir, "a.ts"), path.join(dir, "b.ts")];
  fs.writeFileSync(compA, 'export default () => "A_V1";\n');
  fs.writeFileSync(compB, 'export default () => "B_V1";\n');
  let slots = [compSlot("ui.a", "ui.a", compA), themeSlot(".a { color: red; }")];
  const ui = uiAssets(() => slots, [], undefined, uiInputStamp);
  const [startedA, releaseA] = [deferred(), deferred()];
  const st: WarmState = { ready: false, edited: false, bBuilt: false, bBuiltAtReady: false };
  const spy = {
    prepare: ui.prepare,
    readyEvent: (items?: readonly UiContribution[] | null) => {
      st.bBuiltAtReady = st.bBuilt;
      st.ready = true;
      return ui.readyEvent(items);
    },
    subscribe: ui.subscribe,
  };
  const restore = stubBuild(compA, compB, startedA.resolve, releaseA.promise, st);
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (r) => createUiEventsResponse(r, spy, {}) });
  const abort = new AbortController();
  return {
    dir,
    compB,
    st,
    startedA,
    releaseA,
    server,
    abort,
    addB: () => (slots = [...slots, compSlot("ui.b", "ui.b", compB)]),
    cleanup: async () => {
      restore();
      abort.abort();
      ui.close();
      await server.stop(true);
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

void test("slot added during warmup is hashed before SSE ready and edit delivers ui-update on same stream", async () => {
  const ctx = setupWarmRace();
  try {
    const resP = fetch(`http://127.0.0.1:${String(ctx.server.port)}/api/ui/events`, { signal: ctx.abort.signal });
    await ctx.startedA.promise;
    ctx.addB();
    ctx.releaseA.resolve();
    const reader = (await resP).body?.getReader();
    assert.ok(reader);
    const nextEvent = sseStream(reader);
    const readyB = (await nextEvent("ready")).changed.find((c) => c.componentId === "ui.b");
    assert.ok(readyB && ctx.st.bBuiltAtReady);
    if (!ctx.st.edited) {
      ctx.st.edited = true;
      fs.writeFileSync(ctx.compB, 'export default () => "B_V2";\n');
    }
    const updB = (await nextEvent("ui-update")).changed.find((c) => c.componentId === "ui.b");
    assert.ok(updB && updB.url !== readyB.url);
  } finally {
    await ctx.cleanup();
  }
});

void test("prebuilt metadata mismatch is warmed during prepare instead of reusing stale ref hash", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-hot-prebuilt-meta-"));
  const [shell, comp1, comp2] = [path.join(dir, "s.ts"), path.join(dir, "c1.ts"), path.join(dir, "c2.ts")];
  fs.writeFileSync(shell, "export const ok = true;\n");
  fs.writeFileSync(comp1, 'export default () => "V1";\n');
  fs.writeFileSync(comp2, 'export default () => "V2";\n');
  const prebuilt = await buildPrebuiltUiAssets([compSlot("ui.a", "ui.a", comp1), themeSlot(".a{}")], {
    shellEntry: shell,
  });
  const readUrl = async (code: string) => {
    fs.writeFileSync(comp2, code);
    const ui = uiAssets(
      () => [compSlot("ui.a", "ui.a", comp2, "1.0.1"), themeSlot(".a{}")],
      [],
      prebuilt,
      uiInputStamp,
    );
    try {
      return ui.readyEvent(await ui.prepare()).changed[0]?.url;
    } finally {
      ui.close();
    }
  };
  try {
    const [u1, u2] = [
      await readUrl('export default () => "DISK_A";\n'),
      await readUrl('export default () => "DISK_B";\n'),
    ];
    assert.ok(u1 && u2 && u1 !== u2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test("sync prepare throw still creates SSE response and delivers subsequent updates", async () => {
  const ac = new AbortController();
  let push: ((ev: UiUpdateEvent) => void) | undefined;
  const ui = {
    prepare: () => {
      throw new Error("sync boom");
    },
    readyEvent: (items?: readonly UiContribution[] | null) => {
      assert.equal(items, null);
      return emptyEv;
    },
    subscribe: (cb: (ev: UiUpdateEvent) => void) => {
      push = cb;
      return () => {
        push = undefined;
      };
    },
  };
  const res = createUiEventsResponse(req(ac.signal), ui, {});
  const reader = res.body?.getReader();
  assert.ok(res.status === 200 && reader);
  const nextEvent = sseStream(reader);
  await nextEvent("ready");
  push?.({ revision: 1, changed: [], removed: [] });
  assert.equal((await nextEvent("ui-update")).revision, 1);
  ac.abort();
});

void test("temporarily duplicate componentId keeps SSE subscription alive and recovers", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-hot-dup-"));
  const compA = path.join(dir, "a.ts");
  fs.writeFileSync(compA, 'export default () => "A";\n');
  let slots = [compSlot("ui.a1", "ui.dup", compA), compSlot("ui.a2", "ui.dup", compA), themeSlot(".a{}")];
  let changed: (() => void) | undefined;
  const ui = uiAssets(
    () => slots,
    [],
    undefined,
    undefined,
    undefined,
    (listener) => {
      changed = listener;
      return () => {
        changed = undefined;
      };
    },
  );
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (r) => createUiEventsResponse(r, ui, {}) });
  const abort = new AbortController();
  try {
    const res = await fetch(`http://127.0.0.1:${String(server.port)}/api/ui/events`, { signal: abort.signal });
    const reader = res.body?.getReader();
    assert.ok(reader);
    const nextEvent = sseStream(reader);
    assert.equal((await nextEvent("ready")).changed.length, 0);
    slots = [compSlot("ui.a1", "ui.dup", compA), themeSlot(".a{}")];
    changed?.();
    assert.equal((await nextEvent("ui-update")).changed[0]?.componentId, "ui.dup");
  } finally {
    abort.abort();
    ui.close();
    await server.stop(true);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
