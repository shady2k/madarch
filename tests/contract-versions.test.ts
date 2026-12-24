import assert from "node:assert/strict";
import { test } from "node:test";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";
import { mermaidRenderer, renderer } from "../packages/contracts/renderer/src/index.ts";
import { createRendererRegistryPlugin } from "../plugins/renderer/registry/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";

const token = (version: string): ServiceToken<string> => ({ name: "versioned", version });
const provider = (id: string, provided: ServiceToken<string>): Plugin => ({
  manifest: { version: "0.1.0", id, requires: [], provides: [provided] },
  setup: (context) => {
    context.provide(provided, id);
  },
});
function consumer(required: ServiceToken<string>, read: (value: string | undefined) => void): Plugin {
  return {
    manifest: { version: "0.1.0", id: "consumer", requires: [required], provides: [] },
    setup: (context) => {
      read(context.get(required));
    },
  };
}

const compose = (plugins: readonly Plugin[]) =>
  createKernel({
    plugins,
    grants: Object.fromEntries(
      plugins.map(({ manifest }) => [
        manifest.id,
        { read: [...manifest.requires, ...(manifest.optional ?? [])], provide: manifest.provides },
      ]),
    ),
  });

void test("service versions resolve within a major and major versions coexist", async () => {
  let observed: string | undefined;
  const v1 = provider("old", token("1.5.1"));
  const v2 = provider("current", token("2.0.0"));
  const app = compose([
    consumer(token("1.3.0"), (value) => {
      observed = value;
    }),
    v1,
    v2,
  ]);
  try {
    await app.start();
    assert.equal(app.health().ready, true);
    assert.equal(observed, "old");
    assert.equal(await app.use(token("1.0.0"), (value) => value), "old");
    assert.equal(await app.use(token("2.0.0"), (value) => value), "current");
    await assert.rejects(app.use(token("1.5.2"), () => assert.fail("incompatible service reached")));
  } finally {
    await app.stop();
  }
});

for (const version of ["2.0.0", "1.6.0"]) {
  void test(`rejects an incompatible required version ${version} before setup`, async () => {
    const app = compose([
      provider("old", token("1.5.0")),
      consumer(token(version), () => assert.fail("incompatible dependency reached setup")),
    ]);
    try {
      await assert.rejects(app.start(), /Incompatible service/);
      assert.equal(app.health().ready, false);
    } finally {
      await app.stop();
    }
  });
}

void test("rejects two providers for the same service major", async () => {
  const app = compose([provider("a", token("1.0.0")), provider("b", token("1.1.0"))]);
  try {
    await assert.rejects(app.start(), /Duplicate service/);
  } finally {
    await app.stop();
  }
});

void test("renderer registry preserves source when only a different Mermaid major is installed", async () => {
  const newer = { ...mermaidRenderer, version: "2.0.0" };
  const app = compose([
    createRendererRegistryPlugin(),
    {
      manifest: { version: "0.1.0", id: "mermaid", requires: [renderer], provides: [newer] },
      setup(ctx) {
        ctx.provide(newer, {
          metadata: { id: "mermaid", category: "renderer", format: "mermaid", engine: "mermaid" },
          render: () => assert.fail("the registry tried to call incompatible Mermaid"),
        });
      },
    },
  ]);
  try {
    await app.start();
    assert.equal(app.health().ready, true);
    const source = "flowchart LR\n  A --> B";
    const result = await app.use(renderer, (registry) => registry.render({ format: "mermaid", source }));
    assert.equal(result.status, "unavailable");
    assert.equal(result.source, source);
    assert.equal(result.diagnostics[0]?.code, "RENDERER_UNAVAILABLE");
  } finally {
    await app.stop();
  }
});

void test("an incompatible optional minor does not form a dependency cycle", async () => {
  const minimum = token("1.6.0");
  const output = { name: "optional-consumer", version: "1.0.0" };
  const old = provider("old", token("1.5.0"));
  const app = compose([
    { ...old, manifest: { ...old.manifest, requires: [output] } },
    {
      manifest: { version: "0.1.0", id: "consumer", requires: [], optional: [minimum], provides: [output] },
      setup(ctx) {
        assert.equal(ctx.get(minimum), undefined);
        ctx.provide(output, true);
      },
    },
  ]);
  try {
    await app.start();
    assert.equal(app.health().ready, true);
  } finally {
    await app.stop();
  }
});

for (const [manifestVersion, tokenVersion] of [
  ["1.0.0", "1.1.0"],
  ["1.3.0", "1.0.0"],
] as const) {
  void test(`read grant permits manifest ${manifestVersion} and token ${tokenVersion} in the same major`, async () => {
    const supplied = token("1.3.0");
    let observed: string | undefined;
    const reader = consumer(token(tokenVersion), (value) => {
      observed = value;
    });
    reader.manifest.requires = [token(manifestVersion)];
    const app = createKernel({
      plugins: [reader, provider("version-provider", supplied)],
      grants: { consumer: { read: [token("1.0.0")] }, "version-provider": { provide: [supplied] } },
    });
    try {
      await app.start();
      assert.equal(app.health().ready, true);
      assert.equal(observed, "version-provider");
    } finally {
      await app.stop();
    }
  });
}

void test("host readiness requires the declared major version", async () => {
  const current = token("2.1.0");
  const app = createKernel({
    plugins: [provider("current", current)],
    grants: { current: { provide: [current] } },
    requiredServices: [token("2.0.0")],
  });
  try {
    await app.start();
    assert.equal(app.health().ready, true);
  } finally {
    await app.stop();
  }
});
