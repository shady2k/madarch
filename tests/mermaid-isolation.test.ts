import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

const script = `
    import assert from "node:assert/strict";
    import { createKernel } from "./packages/kernel/src/bootstrap.ts";
    import { mermaidRenderer } from "./packages/contracts/renderer/src/index.ts";
    const snapshot = () => Object.getOwnPropertyDescriptors(globalThis);
    const before = snapshot();
    const { createMermaid } = await import("./plugins/renderer/mermaid/src/index.ts");
    assert.deepEqual(snapshot(), before);
    const plugins = [createMermaid()];
    const denied = createKernel({ plugins, grants: {} });
    await assert.rejects(denied.start());
    await denied.stop();
    assert.deepEqual(snapshot(), before);
    const grants = { mermaid: { read: [], provide: [mermaidRenderer.name] } };
    const input = { format: "mermaid", source: "flowchart LR\\nA-->B" };
    const kernel = createKernel({ plugins, grants });
    await kernel.start();
    assert.deepEqual(snapshot(), before);
    const renderer = await kernel.use(mermaidRenderer, (renderer) => renderer);
    const stop = async () => { await kernel.stop(); assert.deepEqual(snapshot(), before); };
    const controller = new AbortController();
    const aborted = renderer.render(input, controller.signal);
    controller.abort();
    for (const result of [await aborted, await renderer.render(input, controller.signal)]) {
      assert.equal(result.diagnostics[0]?.code, "ABORTED");
      assert.equal(result.svg, undefined);
    }
    assert.equal((await renderer.render(input)).status, "ok");
    assert.deepEqual(snapshot(), before);
    const queue = Array.from({ length: 4 }, () => renderer.render(input));
    await stop();
    for (const result of [...await Promise.all(queue), await renderer.render(input)]) {
      assert.equal(result.diagnostics[0]?.code, "RENDERER_STOPPED");
      assert.equal(result.svg, undefined);
    }
    const fresh = createKernel({ plugins, grants });
    await fresh.start();
    assert.equal((await fresh.use(mermaidRenderer, (api) => api.render(input))).status, "ok");
    await fresh.stop();
    assert.deepEqual(snapshot(), before);
  `;
void test("Mermaid import and lifecycle preserve host globals in a fresh Bun process", () => {
  const result = spawnSync(process.execPath, ["-e", script], { encoding: "utf8", timeout: 15_000 });
  assert.equal(result.status, 0, result.stderr || String(result.error));
});
