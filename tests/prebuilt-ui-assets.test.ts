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
    manifest: { id: "ops-stub", requires: [], provides: [operations.name] },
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
    manifest: { id: "async-ui", requires: [], provides: [token.name] },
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
      "ops-stub": { read: [], provide: [operations.name] },
      "async-ui": { read: [], provide: [token.name] },
      web: { read: [operations.name, token.name], provide: [] },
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
    assert.ok(renderer);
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
