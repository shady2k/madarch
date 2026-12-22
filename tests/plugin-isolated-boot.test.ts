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

type Mod = Record<string, unknown>;
type Loader = (mod: Mod, tmpDir: string) => readonly Plugin[];
type PkgMeta = { readonly rel: string; readonly entry: string };
const ROOT = path.resolve(import.meta.dirname, "..");
const call = (mod: Mod, name: string, args: readonly unknown[] = []): Plugin => {
  const fn = mod[name];
  assert.equal(typeof fn, "function", `missing exported factory ${name}`);
  return (fn as (...a: unknown[]) => Plugin)(...args);
};
const wrapped = (mod: Mod, name: string, args: readonly unknown[]): readonly Plugin[] => [
  (call(mod, name, args) as unknown as { plugin: Plugin }).plugin,
];
const scope = () => ({ resolveScope: () => ({ graphId: "iso", subject: "iso", revision: "1" }) });
const noop = (): undefined => undefined;
const host = () => ({
  current: () => ({ workspaceId: "iso", principal: { id: "iso" }, revision: "1", permissions: {} }),
  subscribe: () => noop,
});
const web = () => ({ port: 0, health: () => ({ live: true, ready: true }), plugins: () => [] });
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
  "plugins/data/graph": (m) => [call(m, "createGraph")],
  "plugins/data/graph-operations": (m) => [
    call(m, "createGraphOperations", [{ ...scope(), onAccessChange: () => noop }]),
  ],
  "plugins/fill/agent": (m) => [call(m, "createFillAgent")],
  "plugins/fill/db-schema": (m) => [call(m, "createFillDbSchema", [{ kinds: [] }])],
  "plugins/fill/markdown": (m) => [call(m, "createFillMarkdown", [{ kinds: [] }])],
  "plugins/fill/repo": (m) => [call(m, "createFillRepo", [{ kinds: [] }])],
  "plugins/interface/cli": (m) => [call(m, "createCli", [diag()])],
  "plugins/interface/mcp": (m) => [call(m, "createMcp")],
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
  "plugins/platform/marketplace": (m) =>
    wrapped(m, "createMarketplace", [{ catalog: { list: () => [], resolve: () => undefined } }]),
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
  "plugins/storage/automation": (m) => [call(m, "createPostgresAutomationStorage")],
  "plugins/storage/graph": (m) => [call(m, "createPostgresGraphStorage")],
  "plugins/storage/graph-memory": (m) => [call(m, "createMemoryGraphStorage")],
  "plugins/storage/operation-receipts": (m) => [call(m, "createPostgresOperationReceipts")],
};

function readPackageEntry(rel: string): string {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, rel, "package.json"), "utf8")) as {
    readonly exports?: Readonly<Record<string, unknown>>;
    readonly main?: unknown;
  };
  const dot = pkg.exports?.["."];
  const relEntry = typeof dot === "string" ? dot : typeof pkg.main === "string" ? pkg.main : undefined;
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
    for (const token of plugin.manifest.provides) byProvide.set(typeof token === "string" ? token : token.name, plugin);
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

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
type Grants = NonNullable<NonNullable<Parameters<typeof createKernel>[0]>["grants"]>;

async function checkReject(plugin: Plugin, grants: Grants, message: RegExp, label: string): Promise<void> {
  const kernel = createKernel({ plugins: [plugin], grants });
  try {
    await assert.rejects(() => kernel.start(), { name: "Error", message }, label);
  } finally {
    await kernel.stop();
  }
}

async function assertSelfBoot(rel: string, plugin: Plugin): Promise<"started" | "pending-requires"> {
  const { id, requires, optional = [], provides } = plugin.manifest;
  await checkReject(plugin, {}, new RegExp(`^Unauthorized plugin: ${escapeRe(id)}$`), rel);
  if (requires.length > 0) {
    await checkReject(plugin, { [id]: { read: [], provide: provides } }, /^Unauthorized read service: /, rel);
  }
  const grant = {
    read: [...requires, ...optional],
    provide: provides,
    ...(id === "telemetry" ? { observeLogs: true } : {}),
  };
  const kernel = createKernel({ plugins: [plugin], grants: { [id]: grant } });
  try {
    await kernel.start();
    // NOTE: health().ready stays until ALX-5217 (Cordis FiberState) merges to work/kernel-v2-stand.
    const ready = kernel.health().ready;
    assert.equal(ready, requires.length === 0, `${rel} (${id}) ready=${String(ready)}`);
    return ready ? "started" : "pending-requires";
  } finally {
    await kernel.stop();
  }
}

async function checkPostgres(mod: Mod, pgUrl: string | undefined): Promise<"pg-live" | "pg-deferred"> {
  const probe = call(mod, "createPostgres", [{ connectionString: pgUrl ?? "postgres://127.0.0.1:1/unused" }]);
  await checkReject(probe, {}, /^Unauthorized plugin: postgres$/, "plugins/storage/postgres");
  await checkReject(probe, { postgres: { read: [], provide: [] } }, /^Unauthorized provide service: storage@1$/, "pg");
  if (!pgUrl) {
    assert.ok(fs.existsSync(path.join(ROOT, "tests/pg/plugin-isolated-boot-pg.test.ts")));
    return "pg-deferred";
  }
  const kernel = createKernel({ plugins: [probe], grants: { postgres: { read: [], provide: [storage.name] } } });
  try {
    await kernel.start();
    assert.equal(kernel.health().ready, true);
  } finally {
    await kernel.stop();
  }
  return "pg-live";
}

const bump = (counts: Record<string, number>, k: string): void => {
  counts[k] = (counts[k] ?? 0) + 1;
};

async function checkOne(pkg: PkgMeta, idx: ReadonlyMap<string, Plugin>, dir: string, counts: Record<string, number>) {
  const mod = (await import(pkg.entry)) as Mod;
  if (pkg.rel === "plugins/platform/i18n") {
    assert.equal(typeof mod.localizationEntry, "string");
    assert.ok(fs.existsSync(mod.localizationEntry as string));
    bump(counts, "localization-entry");
    return;
  }
  if (pkg.rel === "plugins/storage/postgres") {
    bump(counts, await checkPostgres(mod, process.env.MADARCH_TEST_PG_URL?.trim() || undefined));
    return;
  }
  const loaded = [...new Set([...resolveProductPlugins(mod, idx), ...(ADAPTERS[pkg.rel]?.(mod, dir) ?? [])])];
  assert.ok(loaded.length > 0, `No product wiring or typed adapter declared for ${pkg.rel}`);
  for (const plugin of loaded) bump(counts, await assertSelfBoot(pkg.rel, plugin));
}

void describe("isolated kernel boot for all plugins/*/* packages", () => {
  void it("resolves declared entries via product wiring or typed adapters and verifies grant rejection", async () => {
    const plugins = discoverPlugins();
    assert.ok(plugins.length >= 110, `expected >= 110 plugins, found ${String(plugins.length)}`);
    const productIndex = buildProductPluginIndex();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-iso-boot-"));
    const [unhandled, counts] = [[] as unknown[], {} as Record<string, number>];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      for (const pkg of plugins) await checkOne(pkg, productIndex, tmpDir, counts);
      assert.deepEqual(unhandled, []);
      assert.ok(Object.values(counts).reduce((a, b) => a + b, 0) >= plugins.length);
      assert.equal(counts["localization-entry"], 1);
      assert.equal((counts["pg-live"] ?? 0) + (counts["pg-deferred"] ?? 0), 1);
    } finally {
      process.off("unhandledRejection", onUnhandled);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
