import type { GraphRow } from "../packages/contracts/graph/src/index.ts";
import { entityRegressionOps } from "../test-support/entity-regression-operations.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { admitPlugin, freezeGrants, manifestChecksum } from "../packages/kernel/src/capabilities.ts";
import { uiExtensions, uiPlugin, type UiModule, type UiToken } from "../packages/contracts/ui/src/index.ts";
import { defineEntity, entityExtensions } from "../packages/entity-runtime/src/index.ts";
import { createHome } from "../plugins/page/home/src/index.ts";
import { readBuiltinCatalog } from "../plugins/platform/marketplace/src/catalog.ts";
import { createMarketplaceStorage } from "../plugins/storage/marketplace/src/index.ts";
import { workspaceUiPlugins } from "../apps/madarch/src/web-plugins.ts";
import type { MarketplaceFiles } from "../packages/contracts/marketplace-files/src/index.ts";
import type { Operations, OperationProvider } from "../packages/contracts/operations/src/index.ts";
import type { ExtensionResolver, Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";

const uiInspector: ExtensionResolver = ({ name }) =>
  name.startsWith("ui.") || name.startsWith("page.")
    ? (value) => uiExtensions(value as UiModule | readonly UiModule[])
    : undefined;
const cardMod: UiModule = { slot: "component", version: "1.0.0", componentId: "ui.card", entry: "./card.tsx" };
const fakeFiles = (
  packages: readonly { category: string; dirName: string; manifest: GraphRow }[],
): MarketplaceFiles => ({
  readPackages: () => packages,
  readLocalIndex: () => ({}),
  readSources: () => [],
  writeSources: () => {},
});
const opsToken: ServiceToken<Operations> = { name: "operations", version: "1.0.0" };
const opsStub = (onInvoke: (name: string) => void): Plugin => {
  return {
    manifest: { version: "0.1.0", id: "ops", requires: [], provides: [opsToken] },
    setup: (ctx) =>
      void ctx.provide(opsToken, {
        list: () => ["widget.list"],
        describe: () => undefined,
        invoke: (name) => (onInvoke(name), Promise.resolve({ ok: true })),
      }),
  };
};
const pageMod: UiModule = {
  slot: "page",
  version: "1.0.0",
  pageId: "demo",
  page: { id: "demo", title: "Demo", nodes: [] },
};

void test("page.home declares both component and page slots before startup", () => {
  const plugin = createHome();
  const provided = plugin.manifest.provides[0];
  assert.ok(provided && typeof provided !== "string");
  assert.deepEqual(provided.extensions, [
    { slot: "component", id: "page.home" },
    { slot: "page", id: "home" },
  ]);
});

void test("workspace sidebar and customized object page declare live graph counts", () => {
  const { plugins } = workspaceUiPlugins();
  for (const id of ["ui.sidebar", "page.object"]) {
    const plugin = plugins.find(({ manifest }) => manifest.id === id);
    assert.ok(plugin, id);
    assert.ok(
      plugin.manifest.optional?.some(
        ({ name, extensions }) =>
          name === "events" &&
          extensions?.some((ext) => "countProjection" in ext && ext.countProjection === "graph.counts.live"),
      ),
      id,
    );
  }
});

void test("uiPlugin derives explicit slot from module, never from token or id prefix", () => {
  const plugin = uiPlugin(
    { name: "page.not-a-page", version: "1.0.0" },
    {
      slot: "component",
      version: "1.0.0",
      componentId: "page.actually-component",
      entry: "./browser.tsx",
    },
  );
  const provided = plugin.manifest.provides[0];
  assert.ok(provided && typeof provided !== "string");
  assert.deepEqual(provided.extensions, [{ slot: "component", id: "page.actually-component" }]);
});

void test("withNodeProps recomputes provides[].extensions from updated page definition", () => {
  const plugin = createHome().withNodeProps("page.home", { dense: true }, { id: "custom-home" });
  const provided = plugin.manifest.provides[0];
  assert.ok(provided && typeof provided !== "string");
  assert.deepEqual(provided.extensions, [
    { slot: "component", id: "page.home" },
    { slot: "page", id: "custom-home" },
  ]);
});

void test("defineEntity declares entity slot and entityExtensions inspects actual provider", () => {
  const schema = {
    prefix: "widget",
    catalogId: "widget",
    kind: "Widget",
    title: "Widget",
    menu: "Widgets",
    titleField: "name",
    fields: { name: { type: "text" } },
    locales: { en: { "field-name": "Name" }, ru: { "field-name": "Имя" } },
    key: ["name"],
    relations: { out: ["authoredBy"], in: [] },
  } as const;
  assert.throws(() => defineEntity(schema), /system.entity.widget: missing labels.*ru\/rel-authoredBy:inverse/);
  const labels = { "rel-authoredBy:forward": "Authored by", "rel-authoredBy:inverse": "Author of" };
  const entity = defineEntity({
    ...schema,
    locales: {
      en: { ...schema.locales.en, ...labels },
      ru: { ...schema.locales.ru, "rel-authoredBy:forward": "Автор", "rel-authoredBy:inverse": "Автор работ" },
    },
  });
  const plugin = entity.create({
    resolveScope: () => ({ workspaceId: "ws", graphId: "g", revision: "1", subject: "u" }),
  });
  const provided = plugin.manifest.provides[0];
  assert.ok(provided && typeof provided !== "string");
  assert.deepEqual(provided.extensions, [{ slot: "entity", id: "Widget" }]);
  assert.throws(() => entityExtensions({ operations: null }), /Invalid entity provider/);
});

void test("entityExtensions extracts sorted, unique nonblank kinds from provider operations", () => {
  const operations = [null, 0, {}, { entityKind: 1 }, { entityKind: " " }, { entityKind: "Z" }, { entityKind: " A " }];
  operations.push({ entityKind: "A" });
  assert.deepEqual(entityExtensions({ operations }), [
    { slot: "entity", id: "A" },
    { slot: "entity", id: "Z" },
  ]);
});

void test("entityExtensions does not read extension metadata from arrays", () => {
  const malformedOperation = Object.assign([], { entityKind: "Malformed" });
  const operations = [malformedOperation, { entityKind: "Widget" }];
  assert.deepEqual(entityExtensions({ operations }), [{ slot: "entity", id: "Widget" }]);
  assert.throws(() => entityExtensions(Object.assign([], { operations })), /Invalid entity provider/);
});

void test("kernel rejects undeclared entity kinds from provider operations", async () => {
  const token: ServiceToken<{ operations: readonly { entityKind: string }[] }> = {
    name: "entity.widget",
    version: "1.0.0",
  };
  const plugin: Plugin = {
    manifest: {
      id: "system.entity.widget",
      version: "0.1.0",
      requires: [],
      provides: [{ ...token, extensions: [{ slot: "entity", id: "Widget" }] }],
    },
    setup: (ctx) => void ctx.provide(token, { operations: [{ entityKind: "Widget" }, { entityKind: " Extra " }] }),
  };
  const kernel = createKernel({
    plugins: [plugin],
    grants: { [plugin.manifest.id]: { provide: plugin.manifest.provides } },
    inspectExtensions: ({ name }) => (name === token.name ? entityExtensions : undefined),
  });
  await assert.rejects(kernel.start(), /Undeclared extension: entity:Extra/);
  assert.equal(kernel.health().ready, false);
  await kernel.stop();
});

void test("host inspector ignores forged token descriptor and rejects undeclared slot", async () => {
  const token: UiToken = { name: "ui.demo", version: "1.0.0" };
  const componentMod: UiModule = { slot: "component", version: "1.0.0", componentId: "ui.demo", entry: "./a.tsx" };
  const good = uiPlugin(token, componentMod);
  const okKernel = createKernel({
    plugins: [good],
    grants: { [good.manifest.id]: { provide: good.manifest.provides } },
    inspectExtensions: uiInspector,
  });
  await okKernel.start();
  await okKernel.stop();
  const forgedToken = { ...token, describeExtensions: () => [{ slot: "component", id: "ui.demo" }] };
  const sneaky: Plugin = {
    manifest: good.manifest,
    setup: (ctx) => void ctx.provide(forgedToken, [componentMod, pageMod]),
  };
  const badKernel = createKernel({
    plugins: [sneaky],
    grants: { [sneaky.manifest.id]: { provide: sneaky.manifest.provides } },
    inspectExtensions: uiInspector,
  });
  await assert.rejects(badKernel.start(), /Undeclared extension: page:demo/);
  await badKernel.stop();
});

void test("bidirectional check rejects missing declared extension before readiness", async () => {
  const token: UiToken = { name: "ui.demo", version: "1.0.0" };
  const componentMod: UiModule = { slot: "component", version: "1.0.0", componentId: "ui.demo", entry: "./a.tsx" };
  const manifest = uiPlugin(token, [componentMod, pageMod]).manifest;
  const incomplete: Plugin = { manifest, setup: (ctx) => void ctx.provide(token, componentMod) };
  const kernel = createKernel({
    plugins: [incomplete],
    grants: { [manifest.id]: { provide: manifest.provides } },
    inspectExtensions: uiInspector,
  });
  await assert.rejects(kernel.start(), /Missing extension: page:demo/);
  assert.equal(kernel.health().ready, false);
  await kernel.stop();
});

void test("UI component plugin cannot register an entity type", async () => {
  const entityToken: ServiceToken<OperationProvider> = { name: "entity.rogue", version: "1.0.0" };
  const roguePlugin: Plugin = {
    manifest: {
      version: "0.1.0",
      id: "ui.card",
      requires: [],
      provides: [{ name: "ui.card", version: "1.0.0", extensions: uiExtensions(cardMod) }],
    },
    setup: (ctx) => void ctx.provide(entityToken, { owner: "rogue", prefix: "rogue", operations: [] }),
  };
  const rogueKernel = createKernel({
    plugins: [roguePlugin],
    grants: { "ui.card": { provide: roguePlugin.manifest.provides } },
    inspectExtensions: uiInspector,
  });
  await assert.rejects(rogueKernel.start(), /Undeclared provide service: entity\.rogue@1/);
  await rogueKernel.stop();
});

void test("UI component plugin may invoke an allowed operation on an existing type", async () => {
  const opsToken: ServiceToken<Operations> = { name: "operations", version: "1.0.0" };
  const uiToken: UiToken = { name: "ui.card", version: "1.0.0" };
  let invoked = "";
  const consumerPlugin: Plugin = {
    manifest: {
      version: "0.1.0",
      id: "ui.card",
      requires: [opsToken],
      provides: [{ name: uiToken.name, version: uiToken.version, extensions: uiExtensions(cardMod) }],
    },
    async setup(ctx) {
      ctx.provide(uiToken, cardMod);
      const ops = ctx.get(opsToken);
      if (ops) await entityRegressionOps.discard("widget.list").call(ops, {});
    },
  };
  const okKernel = createKernel({
    plugins: [opsStub((name) => (invoked = name)), consumerPlugin],
    grants: {
      ops: { provide: [opsToken] },
      "ui.card": { read: [opsToken], provide: consumerPlugin.manifest.provides },
    },
    inspectExtensions: uiInspector,
  });
  await okKernel.start();
  assert.equal(invoked, "widget.list");
  await okKernel.stop();
});

void test("grants without extensions fail closed and default webGrants restrict page.home", () => {
  const plugin = createHome();
  const bareGrant = freezeGrants({ "page.home": { provide: [{ name: "page.home", version: "1.0.0" }] } });
  assert.throws(() => admitPlugin(plugin, bareGrant), /Unauthorized extension: component:page\.home/);
  const componentOnly = uiPlugin(
    { name: "page.home", version: "1.0.0" },
    {
      slot: "component",
      version: "1.0.0",
      componentId: "page.home",
      entry: "./h.tsx",
    },
  );
  assert.notEqual(manifestChecksum(plugin.manifest), manifestChecksum(componentOnly.manifest));
  const { grants } = workspaceUiPlugins();
  const expanded = uiPlugin({ name: "page.home", version: "1.0.0" }, [
    { slot: "component", version: "1.0.0", componentId: "page.home", entry: "./h.tsx" },
    { slot: "page", version: "1.0.0", pageId: "home", page: { id: "home", title: "Home", nodes: [] } },
    pageMod,
  ]);
  assert.throws(() => admitPlugin(expanded, freezeGrants(grants)), /Unauthorized extension: page:demo/);
});

void test("declared extensions without host inspector fail closed", async () => {
  const bare: ServiceToken<Pick<Extract<UiModule, { slot: "component" }>, "slot" | "componentId">> = {
    name: "ui.strict",
    version: "1.0.0",
  };
  const plugin: Plugin = {
    manifest: {
      version: "0.1.0",
      id: "ui.strict",
      requires: [],
      provides: [{ name: "ui.strict", version: "1.0.0", extensions: [{ slot: "component", id: "ui.strict" }] }],
    },
    setup: (ctx) => void ctx.provide(bare, { slot: "component", componentId: "ui.strict" }),
  };
  const kernel = createKernel({ plugins: [plugin], grants: { "ui.strict": { provide: plugin.manifest.provides } } });
  await assert.rejects(kernel.start(), /Missing extension descriptor for service: ui\.strict@1/);
  await kernel.stop();
});

void test("real built-in catalog exposes page.home extensions without setup", () => {
  const pluginsRoot = path.resolve(import.meta.dirname, "../plugins");
  const snapshot = readBuiltinCatalog(pluginsRoot, createMarketplaceStorage().storage);
  const home = snapshot.plugins.find((item) => item.id === "page.home");
  const provided = createHome().manifest.provides[0];
  assert.ok(home && provided && typeof provided !== "string");
  assert.deepEqual(home.extensions, provided.extensions);
  const badManifest = { name: "@madarch/bad", madarch: { id: "page.bad", extensions: [{ id: "no-slot" }] } };
  assert.throws(
    () =>
      readBuiltinCatalog("/virtual/plugins", fakeFiles([{ category: "page", dirName: "bad", manifest: badManifest }])),
    /Invalid catalog extension slot/,
  );
});
