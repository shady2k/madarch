import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { operations } from "../packages/contracts/operations/src/index.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import type { UiToken } from "../packages/contracts/ui/src/index.ts";
import { createWeb } from "../plugins/interface/web/src/index.ts";
import { buildPrebuiltUiAssets } from "../plugins/interface/web/src/build-prebuilt.ts";
import {
  nativeEntryPath,
  type PrebuiltUiAssets,
  type UiSlotValue,
} from "../plugins/interface/web/src/prebuilt-assets.ts";
import { uiAssets } from "../plugins/interface/web/src/ui-assets.ts";

async function countBlobAllocs(fn: () => Promise<void>): Promise<number> {
  const OrigBlob = globalThis.Blob;
  let count = 0;
  globalThis.Blob = class extends OrigBlob {
    constructor(parts?: BlobPart[], options?: BlobPropertyBag) {
      super(parts, options);
      count += 1;
    }
  } as typeof Blob;
  try {
    await fn();
    return count;
  } finally {
    globalThis.Blob = OrigBlob;
  }
}

function writeFixtures(dir: string) {
  const files = {
    shell: path.join(dir, "shell.ts"),
    loc: path.join(dir, "loc.ts"),
    first: path.join(dir, "first.ts"),
    second: path.join(dir, "second.ts"),
    asyncComp: path.join(dir, "async-comp.ts"),
  };
  fs.writeFileSync(files.shell, "export const ok = true;\n");
  fs.writeFileSync(files.loc, "export const ok = true;\n");
  fs.writeFileSync(files.first, 'export default () => "FIRST_RENDERER";\n');
  fs.writeFileSync(files.second, 'export default () => "SECOND_RENDERER";\n');
  fs.writeFileSync(files.asyncComp, 'export default () => "ASYNC_COMPONENT";\n');
  return files;
}

function stubOps(): Plugin {
  return {
    manifest: { version: "0.1.0", id: "ops-stub", requires: [], provides: [operations] },
    setup(ctx) {
      ctx.provide(operations, {
        list: () => [],
        describe: () => undefined,
        invoke: () => Promise.reject(new Error("no")),
      });
    },
  };
}

async function collectViaCreateWeb(token: UiToken, entry: string): Promise<PrebuiltUiAssets> {
  const asyncPlugin: Plugin = {
    manifest: { version: "0.1.0", id: "async-ui", requires: [], provides: [token] },
    async setup(ctx) {
      await Promise.resolve();
      ctx.provide(token, { slot: "component", version: "1.0.0", componentId: "ui.async", entry });
    },
  };
  let collected: PrebuiltUiAssets | undefined;
  const web = createWeb(
    {
      health: () => ({ live: true, ready: true }),
      plugins: () => [],
      port: 0,
      collectPrebuilt: (assets) => {
        collected = assets;
      },
    },
    [token],
  );
  const kernel = createKernel({
    plugins: [stubOps(), asyncPlugin, web],
    grants: {
      "ops-stub": { read: [], provide: [operations] },
      "async-ui": { read: [], provide: [token] },
      web: { read: [operations, token], provide: [] },
    },
  });
  await kernel.start();
  await kernel.stop();
  assert.ok(collected, "createWeb collectPrebuilt did not fire");
  return collected;
}

void test("prebuilt UI assets preserve slot identity, decode spaces, collect async setup, and reuse Blobs", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch space prebuilt-"));
  try {
    const files = writeFixtures(dir);
    const encoded = new URL(`file://${files.first}`).pathname;
    assert.equal(nativeEntryPath(encoded), files.first);
    const asyncPrebuilt = await collectViaCreateWeb({ name: "ui.async", version: "1.0.0" }, files.asyncComp);
    assert.match(asyncPrebuilt.modules.join("\n"), /ASYNC_COMPONENT/);
    const slots: UiSlotValue[] = [
      { owner: "ui.renderer.a", value: { slot: "renderer", version: "1.0.0", formats: ["md"], entry: encoded } },
      { owner: "ui.renderer.b", value: { slot: "renderer", version: "1.0.0", formats: ["md"], entry: files.second } },
    ];
    const prebuilt = await buildPrebuiltUiAssets(slots, { shellEntry: files.shell, localizationEntry: files.loc });
    const ui = uiAssets(() => slots, [], prebuilt);
    const [renderer] = ui.list();
    assert.ok(renderer?.slot === "renderer");
    assert.equal(
      await countBlobAllocs(async () => {
        assert.equal(await ui.hasAsset(renderer.url), true);
      }),
      0,
    );
    const [a, b] = [await ui.asset(renderer.url), await ui.asset(renderer.url)];
    assert.equal(a, b);
    assert.match((await a?.text()) ?? "", /FIRST_RENDERER/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test("prebuilt entry matching accepts compiled /$bunfs/ paths with matching basename and rejects mismatches", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-bunfs-"));
  try {
    const files = writeFixtures(dir);
    const slot: UiSlotValue = {
      owner: "ui.comp.a",
      value: { slot: "component", version: "1.0.0", componentId: "ui.comp.a", entry: files.first },
    };
    const prebuilt = await buildPrebuiltUiAssets([slot], { shellEntry: files.shell });
    const makeUi = (entry: string) => {
      const nextSlot: UiSlotValue = {
        owner: "ui.comp.a",
        value: { slot: "component", version: "1.0.0", componentId: "ui.comp.a", entry },
      };
      return uiAssets(() => [nextSlot], [], prebuilt, 0);
    };
    const sameBase = makeUi("/$bunfs/root/" + path.basename(files.first));
    const [okItem] = sameBase.list();
    assert.ok(okItem?.slot === "component");
    assert.equal(await sameBase.hasAsset(okItem.url), true);
    assert.match((await (await sameBase.asset(okItem.url))?.text()) ?? "", /FIRST_RENDERER/);
    const badBase = makeUi("/$bunfs/root/other.ts");
    const [badBaseItem] = badBase.list();
    assert.ok(badBaseItem?.slot === "component");
    assert.equal(await badBase.hasAsset(badBaseItem.url), false);
    const otherDisk = path.join(dir, "sub", path.basename(files.first));
    fs.mkdirSync(path.dirname(otherDisk), { recursive: true });
    fs.writeFileSync(otherDisk, 'export default () => "DISK_OVERRIDE";\n');
    const disk = makeUi(otherDisk);
    const [diskItem] = disk.list();
    assert.ok(diskItem?.slot === "component");
    assert.match((await (await disk.asset(diskItem.url))?.text()) ?? "", /DISK_OVERRIDE/);
    sameBase.close();
    badBase.close();
    disk.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
