import assert from "node:assert/strict";
import { test } from "node:test";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";

const service = { name: "fixture", version: "1.0.0" };
const valid = { id: "fixture", version: "0.2.0", requires: [], provides: [service] };
const withoutVersion = { id: valid.id, requires: valid.requires, provides: valid.provides };

const invalid = [
  ["missing plugin version", withoutVersion, /Invalid plugin version: fixture/],
  ["invalid plugin version", { ...valid, version: "latest" }, /Invalid plugin version: fixture/],
  ["string provide", { ...valid, provides: [service.name] }, /Invalid capability reference/],
  ["missing required contract version", { ...valid, requires: [{ name: service.name }] }, /Invalid capability version/],
  ["missing optional contract version", { ...valid, optional: [{ name: service.name }] }, /Invalid capability version/],
] as const;

for (const [label, manifest, error] of invalid) {
  void test(`rejects ${label} before any migration or setup`, async () => {
    const guard = () => assert.fail("invalid plugin stack reached migration or setup");
    const earlier: Plugin = {
      manifest: { id: "earlier", version: "0.1.0", requires: [], provides: [] },
      migrations: [{ id: "init", checksum: "init", apply: guard }],
      setup: guard,
    };
    const plugin: Plugin = { manifest: manifest as unknown as Plugin["manifest"], setup: guard };
    const kernel = createKernel({
      plugins: [earlier, plugin],
      grants: { earlier: {}, fixture: { read: [service], provide: [service] } },
    });
    try {
      await assert.rejects(kernel.start(), error);
    } finally {
      await kernel.stop();
    }
  });
}

void test("manifest metadata stays on the admitted release until a replacement publishes", async () => {
  const make = (version: string): Plugin => ({
    manifest: { ...valid, version },
    setup(ctx) {
      ctx.provide(service, version);
    },
  });
  const original = make("0.2.0");
  const kernel = createKernel({ plugins: [original], grants: { fixture: { provide: [service] } } });
  await kernel.start();
  try {
    original.manifest.version = "9.0.0";
    assert.equal(kernel.manifests()[0]?.version, "0.2.0");
    const failed = make("0.3.0");
    failed.setup = () => {
      throw new Error("fixture setup failed");
    };
    await assert.rejects(kernel.replace(failed), /fixture setup failed/);
    assert.equal(kernel.manifests()[0]?.version, "0.2.0");
    await kernel.replace(make("0.4.0"));
    assert.equal(kernel.manifests()[0]?.version, "0.4.0");
  } finally {
    await kernel.stop();
  }
});
