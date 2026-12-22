import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { storage } from "../packages/contracts/storage/src/index.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";

type Mod = Record<string, unknown>;
type Loader = (mod: Mod, tmpDir: string) => readonly Plugin[];
const ROOT = path.resolve(import.meta.dirname, "..");
const pascal = (s: string) =>
  s
    .split("-")
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join("");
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

const LOADERS: Readonly<Record<string, Loader>> = {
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
  "plugins/preset/dev-workspace": (m) => [call(m, "createDevWorkspace", [scope()])],
  "plugins/preset/product-management": (m) => [call(m, "createProductManagement", [scope()])],
  "plugins/queue/pg-boss": (m) => [call(m, "createPgBossQueue")],
  "plugins/renderer/archify": (m) => [call(m, "createArchify")],
  "plugins/renderer/likec4": (m) => [call(m, "createLikeC4")],
  "plugins/renderer/markdown": (m) => [call(m, "createMarkdown")],
  "plugins/renderer/mermaid": (m) => [call(m, "createMermaid"), call(m, "createMermaidUi")],
  "plugins/renderer/registry": (m) => [call(m, "createRendererRegistryPlugin")],
  "plugins/source/git": (m, dir) => [call(m, "createGitSource", [dir])],
  "plugins/source/worktree": (m, dir) => [call(m, "createWorktreeSource", [dir])],
  "plugins/storage/ai": (m) => [call(m, "createPostgresAiStorage")],
  "plugins/storage/automation": (m) => [call(m, "createPostgresAutomationStorage")],
  "plugins/storage/graph": (m) => [call(m, "createPostgresGraphStorage")],
  "plugins/storage/graph-memory": (m) => [call(m, "createMemoryGraphStorage")],
  "plugins/storage/operation-receipts": (m) => [call(m, "createPostgresOperationReceipts")],
  "plugins/view/automations": (m) => [call(m, "createAutomationsView")],
};

function discoverPlugins(): string[] {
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
        .map((n) => `plugins/${cat}/${n}`);
    });
}

function loadByContract(rel: string, mod: Mod, tmpDir: string): readonly Plugin[] {
  const explicit = LOADERS[rel];
  if (explicit) return explicit(mod, tmpDir);
  const [, cat, slug = ""] = rel.split("/");
  if (cat === "entity") return [call(mod, `createEntity${pascal(slug)}`, [scope()])];
  if (cat === "ui" || cat === "view" || cat === "nav") return [call(mod, `create${pascal(slug)}`)];
  throw new Error(`No declared product loader contract for ${rel}`);
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

async function checkReject(
  plugin: Plugin,
  grants: NonNullable<NonNullable<Parameters<typeof createKernel>[0]>["grants"]>,
  message: RegExp,
  label: string,
): Promise<void> {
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

async function checkOne(rel: string, tmpDir: string, counts: Record<string, number>): Promise<void> {
  const entry = path.join(ROOT, rel, "src/index.ts");
  assert.ok(fs.existsSync(entry), `${rel} missing src/index.ts`);
  const mod = (await import(entry)) as Mod;
  if (rel === "plugins/platform/i18n") {
    assert.equal(typeof mod.localizationEntry, "string");
    assert.ok(fs.existsSync(mod.localizationEntry as string));
    bump(counts, "localization-entry");
    return;
  }
  if (rel === "plugins/storage/postgres") {
    bump(counts, await checkPostgres(mod, process.env.MADARCH_TEST_PG_URL?.trim() || undefined));
    return;
  }
  for (const plugin of loadByContract(rel, mod, tmpDir)) bump(counts, await assertSelfBoot(rel, plugin));
}

void describe("isolated kernel boot for all plugins/*/* packages", () => {
  void it("enforces contract loading, missing-grant rejection, and clean start/stop", async () => {
    const plugins = discoverPlugins();
    assert.ok(plugins.length >= 110, `expected >= 110 plugins, found ${String(plugins.length)}`);
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-iso-boot-"));
    const [unhandled, counts] = [[] as unknown[], {} as Record<string, number>];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      for (const rel of plugins) await checkOne(rel, tmpDir, counts);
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
