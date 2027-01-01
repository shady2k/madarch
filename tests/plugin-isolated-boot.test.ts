import { z } from "zod";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { buildEntityWiring } from "../apps/madarch/src/entities.ts";
import { workspaceUiPlugins } from "../apps/madarch/src/web-plugins.ts";
import { storage } from "../packages/contracts/storage/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import { assertActiveDisposed, assertSelfBoot, checkReject } from "./plugin-isolated-boot-support.ts";

const exportsSchema = z.looseObject({});
type Mod = z.infer<typeof exportsSchema>;
type FactoryArgs = readonly (object | string)[];
type Loader = (mod: Mod, tmpDir: string) => readonly Plugin[];
type PkgMeta = { readonly rel: string; readonly entry: string };
const ROOT = path.resolve(import.meta.dirname, "..");
const capability = z.object({ name: z.string(), version: z.string() });
const pluginSurface = z.object({
  manifest: z.object({
    id: z.string(),
    version: z.string(),
    requires: capability.array(),
    provides: capability.array(),
  }),
  setup: z.custom<Plugin["setup"]>((value) => typeof value === "function"),
});
const pluginResult = z.custom<Plugin>((value) => pluginSurface.safeParse(value).success);
const wrappedResult = z.object({ plugin: pluginResult });
const factory = z.custom<(...args: FactoryArgs) => object>((value) => typeof value === "function");

const call = (mod: Mod, name: string, args: FactoryArgs = []): Plugin =>
  pluginResult.parse(factory.parse(mod[name])(...args));
const wrapped = (mod: Mod, name: string, args: FactoryArgs): readonly Plugin[] => [
  wrappedResult.parse(factory.parse(mod[name])(...args)).plugin,
];
const scope = () => ({ resolveScope: () => ({ graphId: "iso", subject: "iso", revision: "1" }) });
const noop = (): undefined => undefined;
const host = () => ({
  current: () => ({ workspaceId: "iso", principal: { id: "iso" }, revision: "1", permissions: {} }),
  subscribe: () => noop,
});
const web = () => ({
  port: 0,
  collectPrebuilt: noop,
  health: () => ({ live: true, ready: true }),
  plugins: () => [],
});
const diag = () => ({
  health: () => ({ live: true, ready: false }),
  observability: {
    logger: () => ({ log: noop }),
    logs: { subscribe: () => noop },
    metric: () => ({ increment: noop, observe: noop }),
  },
});

const ADAPTERS: Readonly<Record<string, Loader>> = {
  "plugins/ai/acp": (m) => [call(m, "createAcpProvider", [{ profiles: [] }])],
  "plugins/auth/local": (m) => [call(m, "createLocalAuth")],
  "plugins/data/graph": (m) => [call(m, "createGraph")],
  "plugins/data/graph-operations": (m) => [
    call(m, "createGraphOperations", [{ ...scope(), onAccessChange: () => noop }]),
  ],
  "plugins/fill/agent": (m) => [call(m, "createFillAgent")],
  "plugins/fill/db-schema": (m) => [call(m, "createFillDbSchema", [{ kinds: [] }])],
  "plugins/fill/markdown": (m) => [call(m, "createFillMarkdown", [{ kinds: [] }])],
  "plugins/fill/repo": (m) => [call(m, "createFillRepo", [{ kinds: [] }])],
  "plugins/interface/web": (m) => [call(m, "createWeb", [web(), []])],
  "plugins/interface/webhooks": (m) => [call(m, "createWebhooks", [{ routes: {}, subscriptions: [] }])],
  "plugins/platform/ai": (m) => [call(m, "createAiPlatform", [{ host: host(), consumers: [], driverIds: [] }])],
  "plugins/platform/automation": (m) => [call(m, "createQueuedAutomation")],
  "plugins/platform/automation-operations": (m) => [
    call(m, "createAutomationOperations", [() => ({})]),
    call(m, "createAutomationRunOperations"),
  ],
  "plugins/platform/events": (m) => [call(m, "createEvents")],
  "plugins/platform/fill": (m) => [call(m, "createFill")],
  "plugins/platform/i18n": (m) => [call(m, "createI18n")],
  "plugins/platform/marketplace": (m) =>
    wrapped(m, "createMarketplace", [
      { pluginsRoot: path.resolve(ROOT, "plugins"), builtin: { templates: [], plugins: [] } },
    ]),
  "plugins/platform/network": (m) => [call(m, "createNetwork")],
  "plugins/platform/operations": (m) => [call(m, "createOperations", [{ host: host(), providers: [] }])],
  "plugins/platform/source-excerpt": (m) => [call(m, "createSourceExcerpt")],
  "plugins/platform/telemetry": (m) => [call(m, "createTelemetry", [noop])],
  "plugins/platform/translation": (m) => [
    call(m, "createTranslation", [{ ai: { generate: () => Promise.resolve({ text: "" }) } }]),
  ],
  "plugins/platform/workspace": (m, dir) => wrapped(m, "createWorkspace", [{ stateFile: path.join(dir, "ws.json") }]),
  "plugins/queue/pg-boss": (m) => [call(m, "createPgBossQueue")],
  "plugins/renderer/archify": (m) => [call(m, "createArchify")],
  "plugins/renderer/likec4": (m) => [call(m, "createLikeC4")],
  "plugins/renderer/mermaid": (m) => [call(m, "createMermaid")],
  "plugins/renderer/registry": (m) => [call(m, "createRendererRegistryPlugin")],
  "plugins/source/git": (m, dir) => [call(m, "createGitSource", [dir])],
  "plugins/source/worktree": (m, dir) => [call(m, "createWorktreeSource", [dir])],
  "plugins/storage/ai": (m) => [call(m, "createPostgresAiStorage")],
  "plugins/storage/auth": (m) => [call(m, "createPostgresAuthStorage")],
  "plugins/storage/automation": (m) => [call(m, "createPostgresAutomationStorage")],
  "plugins/storage/graph": (m) => [call(m, "createPostgresGraphStorage")],
  "plugins/storage/graph-memory": (m) => [call(m, "createMemoryGraphStorage")],
  "plugins/storage/marketplace": (m) => wrapped(m, "createMarketplaceStorage", []),
  "plugins/storage/operation-receipts": (m) => [call(m, "createPostgresOperationReceipts")],
  "plugins/storage/workspace": (m) => wrapped(m, "createWorkspaceStorage", []),
};

const packageEntry = z.object({
  exports: z.looseObject({ ".": z.string().optional() }).optional(),
  main: z.string().optional(),
});

function readPackageEntry(rel: string): string {
  const pkg = packageEntry.parse(JSON.parse(fs.readFileSync(path.join(ROOT, rel, "package.json"), "utf8")));
  const dot = pkg.exports?.["."];
  const relEntry = dot ?? pkg.main;
  assert.ok(relEntry, `${rel} package.json must declare exports["."] or main`);
  const full = path.resolve(ROOT, rel, relEntry);
  assert.ok(fs.existsSync(full), `${rel} declared entry missing: ${relEntry}`);
  return full;
}

function discoverPlugins(): PkgMeta[] {
  const root = path.join(ROOT, "plugins");
  return fs
    .readdirSync(root)
    .sort()
    .flatMap((cat) => {
      const dir = path.join(root, cat);
      if (!fs.statSync(dir).isDirectory()) return [];
      return fs
        .readdirSync(dir)
        .sort()
        .filter((n) => fs.existsSync(path.join(dir, n, "package.json")))
        .map((n) => ({ rel: `plugins/${cat}/${n}`, entry: readPackageEntry(`plugins/${cat}/${n}`) }));
    });
}

function buildProductPluginIndex(): Map<string, Plugin> {
  const s = scope().resolveScope;
  const plugins = [
    ...workspaceUiPlugins().plugins,
    ...buildEntityWiring(s, "product-management").plugins,
    ...buildEntityWiring(s, "dev-workspace").plugins,
  ];
  const byProvide = new Map<string, Plugin>();
  for (const plugin of plugins) {
    for (const token of plugin.manifest.provides) byProvide.set(token.name, plugin);
  }
  return byProvide;
}

function resolveProductPlugins(mod: Mod, index: ReadonlyMap<string, Plugin>): Plugin[] {
  const found = new Set<Plugin>();
  for (const value of Object.values(mod)) {
    if (typeof value !== "object" || value === null || !("name" in value)) continue;
    const hit = typeof value.name === "string" ? index.get(value.name) : undefined;
    if (hit) found.add(hit);
  }
  return [...found];
}

function resolveEntityFallback(rel: string, mod: Mod): Plugin[] {
  if (!rel.startsWith("plugins/entity/")) return [];
  const factories = Object.entries(mod).filter(([k, v]) => k.startsWith("createEntity") && typeof v === "function");
  return factories.map(([, fn]) => (fn as (opts: ReturnType<typeof scope>) => Plugin)(scope()));
}

async function checkPostgres(mod: Mod, pgUrl: string | undefined): Promise<"pg-live" | "pg-deferred"> {
  const probe = call(mod, "createPostgres", [{ connectionString: pgUrl ?? "postgres://127.0.0.1:1/unused" }]);
  await checkReject(probe, {}, /^Unauthorized plugin: postgres$/, "plugins/storage/postgres");
  await checkReject(probe, { postgres: { read: [], provide: [] } }, /^Unauthorized provide service: storage@1$/, "pg");
  if (!pgUrl) {
    assert.ok(fs.existsSync(path.join(ROOT, "tests/pg/plugin-isolated-boot-pg.test.ts")));
    return "pg-deferred";
  }
  const kernel = createKernel({ plugins: [probe], grants: { postgres: { read: [], provide: [storage] } } });
  await assertActiveDisposed(kernel, "postgres", "plugins/storage/postgres");
  return "pg-live";
}

const bump = (counts: Record<string, number>, k: string): void => {
  counts[k] = (counts[k] ?? 0) + 1;
};

async function bootOnePlugin(pkgRel: string, plugin: Plugin, counts: Record<string, number>): Promise<void> {
  const outcome = await assertSelfBoot(pkgRel, plugin);
  if (outcome === "pg-deferred-requires") {
    assert.ok(fs.existsSync(path.join(ROOT, "tests/pg/plugin-isolated-boot-pg.test.ts")));
  }
  bump(counts, outcome);
}

async function checkNonPluginEntry(rel: string, mod: Mod, counts: Record<string, number>): Promise<boolean> {
  if (rel === "plugins/interface/cli") {
    assert.equal(typeof mod.runCli, "function", `${rel} must export runCli`);
    const run = mod.runCli as (args: readonly string[], rt: ReturnType<typeof diag>) => Promise<{ exitCode: number }>;
    assert.equal((await run(["status"], diag())).exitCode, 0, `${rel} runCli status must succeed`);
    bump(counts, "runner-entry");
    return true;
  }
  if (rel === "plugins/interface/mcp") {
    assert.equal(typeof mod.runMcp, "function", `${rel} must export runMcp`);
    bump(counts, "runner-entry");
    return true;
  }
  return false;
}

function resolveLoadedPlugins(pkgRel: string, mod: Mod, idx: ReadonlyMap<string, Plugin>, dir: string): Plugin[] {
  const base = [...resolveProductPlugins(mod, idx), ...(ADAPTERS[pkgRel]?.(mod, dir) ?? [])];
  return [...new Set(base.length > 0 ? base : resolveEntityFallback(pkgRel, mod))];
}

async function checkOne(pkg: PkgMeta, idx: ReadonlyMap<string, Plugin>, dir: string, counts: Record<string, number>) {
  const mod = exportsSchema.parse(await import(pkg.entry));
  if (pkg.rel === "plugins/storage/postgres") {
    bump(counts, await checkPostgres(mod, process.env.MADARCH_TEST_PG_URL?.trim() || undefined));
    return;
  }
  if (await checkNonPluginEntry(pkg.rel, mod, counts)) return;
  const loaded = resolveLoadedPlugins(pkg.rel, mod, idx, dir);
  assert.ok(loaded.length > 0, `No product wiring or typed adapter declared for ${pkg.rel}`);
  for (const plugin of loaded) await bootOnePlugin(pkg.rel, plugin, counts);
}

void describe("isolated kernel boot for all plugins/*/* packages", () => {
  void it("resolves declared entries, verifies grant rejection, and checks native Cordis FiberState transitions", async () => {
    const plugins = discoverPlugins();
    assert.ok(plugins.length >= 111, `expected >= 111 plugins, found ${String(plugins.length)}`);
    const productIndex = buildProductPluginIndex();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-iso-boot-"));
    let unhandled = 0;
    const counts: Record<string, number> = {};
    const onUnhandled = () => {
      unhandled += 1;
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      for (const pkg of plugins) await checkOne(pkg, productIndex, tmpDir, counts);
      assert.equal(unhandled, 0);
      assert.ok(Object.values(counts).reduce((a, b) => a + b, 0) >= plugins.length);
      assert.ok((counts["active-disposed"] ?? 0) > 0);
      assert.ok((counts["pending-and-cycled"] ?? 0) >= 40);
      assert.equal(counts["pg-deferred-requires"], 1);
      assert.equal((counts["pg-live"] ?? 0) + (counts["pg-deferred"] ?? 0), 1);
    } finally {
      process.off("unhandledRejection", onUnhandled);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
