import { compositionPermissions, wireEntityPlugins } from "../apps/madarch/src/entities.ts";
import { readBuiltinCatalog } from "../plugins/platform/marketplace/src/index.ts";
import { createMarketplaceStorage } from "../plugins/storage/marketplace/src/index.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { CatalogItem, CatalogSnapshot, ContractRef } from "../packages/contracts/marketplace/src/index.ts";
import { readFileSync } from "node:fs";
import { recordPlugins, resolveComposition } from "../plugins/platform/workspace/src/composition.ts";
import {
  compatibleContract,
  contractGraph,
  effectivePlugins,
  listPlugins,
  type PluginPolicy,
} from "../plugins/platform/workspace/src/plugin-policy.ts";

const ref = (name: string, version: string): ContractRef => ({ name, version });

function plugin(
  id: string,
  contracts: { readonly provides?: readonly ContractRef[]; readonly requires?: readonly ContractRef[] } = {},
): CatalogItem {
  return {
    id,
    packageName: `@madarch/plugin-${id}`,
    title: id,
    description: "",
    kind: "plugin",
    category: "platform",
    source: "builtin",
    builtin: true,
    ...(contracts.provides ? { provides: contracts.provides } : {}),
    ...(contracts.requires ? { requires: contracts.requires } : {}),
  };
}

const catalog = (...plugins: readonly CatalogItem[]): CatalogSnapshot => ({ templates: [], plugins });

void test("a compatible provider with another ID can replace a disabled provider", () => {
  const store = catalog(
    plugin("primary-store", { provides: [ref("store", "1.2.0")] }),
    plugin("alt-store", { provides: [ref("store", "1.5.0")] }),
    plugin("app", { requires: [ref("store", "1.0.0")] }),
  );
  const selection = {
    catalog: store,
    available: new Set(["primary-store", "alt-store", "app"]),
    policy: {},
  };
  const graph = contractGraph(store);
  const active = effectivePlugins(["primary-store", "app"], new Set(), graph, {});
  const listed = listPlugins(store, active, selection.available, {});
  assert.deepEqual(listed.find(({ id }) => id === "primary-store")?.dependentContracts, [
    { id: "app", contracts: [ref("store", "1.0.0")] },
  ]);
  assert.throws(
    () => resolveComposition(selection, { plugins: ["primary-store", "app"] }, { disable: ["primary-store"] }),
    /Cannot disable primary-store: app requires contract store@1\.0\.0/,
  );
  const replaced = resolveComposition(
    selection,
    { plugins: ["primary-store", "app"] },
    { enable: ["alt-store"], disable: ["primary-store"] },
  );
  assert.deepEqual([...(replaced.enable ?? [])].sort(), ["alt-store", "app"]);
  assert.deepEqual(replaced.disable, ["primary-store"]);
});

void test("an incompatible contract version is rejected", () => {
  assert.equal(compatibleContract(ref("store", "1.5.0"), ref("store", "1.0.0")), true);
  assert.equal(compatibleContract(ref("store", "1.9.0"), ref("store", "1.10.0")), false);
  assert.equal(compatibleContract(ref("store", "2.0.0"), ref("store", "1.0.0")), false);
  const store = catalog(
    plugin("old-store", { provides: [ref("store", "1.9.0")] }),
    plugin("app", { requires: [ref("store", "2.0.0")] }),
  );
  const available = new Set(["old-store", "app"]);
  const listed = listPlugins(store, new Set(), available, {});
  assert.equal(listed.find(({ id }) => id === "app")?.available, false);
  assert.throws(
    () => resolveComposition({ catalog: store, available, policy: {} }, { plugins: [] }, { enable: ["app"] }),
    /Missing compatible contract store@2\.0\.0 required by app \(incompatible providers: 1\.9\.0\)/,
  );
});

void test("the last storage provider cannot be disabled", () => {
  const pg = plugin("postgres", { provides: [ref("storage", "1.0.0")] });
  const data = plugin("auth-storage", {
    provides: [ref("auth.store", "1.0.0")],
    requires: [ref("storage", "1.0.0")],
  });
  const store = catalog(pg, data);
  assert.throws(
    () =>
      resolveComposition(
        { catalog: catalog(pg), available: new Set(["postgres"]), policy: {} },
        { plugins: ["postgres"] },
        { disable: ["postgres"] },
      ),
    /Cannot disable last storage provider postgres/,
  );
  assert.throws(
    () =>
      resolveComposition(
        { catalog: store, available: new Set(["postgres", "auth-storage"]), policy: {} },
        { plugins: ["postgres", "auth-storage"] },
        { disable: ["postgres"] },
      ),
    /Cannot disable last storage provider postgres: auth-storage requires contract storage@1\.0\.0/,
  );
});

void test("installing a second storage package is not enough to replace the active provider", () => {
  const pg = plugin("postgres", { provides: [ref("storage", "1.0.0")] });
  const alt = plugin("sqlite-alt", { provides: [ref("storage", "1.0.0")] });
  const data = plugin("auth-storage", {
    provides: [ref("auth.store", "1.0.0")],
    requires: [ref("storage", "1.0.0")],
  });
  const store = catalog(pg, alt, data);
  const available = new Set(["postgres", "sqlite-alt", "auth-storage"]);
  const policy: PluginPolicy = { storageReady: (id) => id === "postgres" };
  assert.throws(
    () =>
      resolveComposition(
        { catalog: store, available, policy },
        { plugins: ["postgres", "auth-storage"] },
        { enable: ["sqlite-alt"], disable: ["postgres"] },
      ),
    /Cannot disable last storage provider postgres: auth-storage requires contract storage@1\.0\.0/,
  );
  const installed = resolveComposition(
    { catalog: store, available, policy },
    { plugins: ["postgres", "auth-storage"] },
    { enable: ["sqlite-alt"] },
  );
  assert.deepEqual([...(installed.enable ?? [])].sort(), ["auth-storage", "postgres", "sqlite-alt"]);
  assert.throws(
    () =>
      resolveComposition(
        { catalog: store, available, policy },
        { plugins: ["postgres", "auth-storage", "sqlite-alt"] },
        { disable: ["postgres"] },
      ),
    /Cannot disable last storage provider postgres/,
  );
});

void test("a ready storage provider with another ID can replace the active provider", () => {
  const pg = plugin("postgres", { provides: [ref("storage", "1.0.0")] });
  const alt = plugin("sqlite-alt", { provides: [ref("storage", "1.0.0")] });
  const data = plugin("auth-storage", {
    provides: [ref("auth.store", "1.0.0")],
    requires: [ref("storage", "1.0.0")],
  });
  const store = catalog(pg, alt, data);
  const available = new Set(["postgres", "sqlite-alt", "auth-storage"]);
  const policy: PluginPolicy = { storageReady: (id) => id === "postgres" || id === "sqlite-alt" };
  const replaced = resolveComposition(
    { catalog: store, available, policy },
    { plugins: ["postgres", "auth-storage"] },
    { enable: ["sqlite-alt"], disable: ["postgres"] },
  );
  assert.deepEqual([...(replaced.enable ?? [])].sort(), ["auth-storage", "sqlite-alt"]);
  assert.deepEqual(replaced.disable, ["postgres"]);
});

void test("real entity manifests expand prerequisites and hide broken legacy selections", () => {
  const ids = ["test-result", "test-case", "file", "repository", "use-case", "software-system"];
  const snapshot = catalog(
    plugin("graph", { provides: [ref("graph", "1.0.0")] }),
    ...ids.map((id) =>
      plugin(
        id,
        (
          JSON.parse(readFileSync(`plugins/entity/${id}/package.json`, "utf8")) as {
            madarch: Parameters<typeof plugin>[1];
          }
        ).madarch,
      ),
    ),
  );
  const selection = { catalog: snapshot, available: new Set([...ids, "graph"]) };
  const added = resolveComposition(selection, { plugins: [] }, { enable: ["test-result", "use-case"] });
  assert.deepEqual(new Set(added.enable), new Set([...ids, "graph"]));
  assert.throws(
    () => resolveComposition(selection, { plugins: added.enable ?? [] }, { disable: ["software-system"] }),
    /Cannot disable software-system: use-case requires contract entity.software-system/,
  );
  const legacy = {
    id: "legacy",
    name: "Legacy",
    contentLanguage: "en",
    translationLanguages: [],
    timeZone: "UTC",
    createdAt: "",
    updatedAt: "",
    plugins: ["graph", "test-result", "test-case", "file", "use-case"],
  };
  assert.deepEqual([...recordPlugins(legacy, snapshot, {})], ["graph"]);
  assert.deepEqual(recordPlugins({ ...legacy, plugins: added.enable ?? [] }, snapshot, {}), new Set([...ids, "graph"]));
});

void test("slice zero recipes only select their declared entities and graph", () => {
  const snapshot = readBuiltinCatalog("plugins", createMarketplaceStorage().storage);
  const selection = { catalog: snapshot, available: new Set(snapshot.plugins.map(({ id }) => id)) };
  for (const recipe of [[], ["milestone", "task"], ["document", "glossary-term"]]) {
    const resolved = resolveComposition(selection, { plugins: [] }, { enable: recipe });
    const enabled = new Set(resolved.enable);
    assert.deepEqual(enabled, new Set(recipe.length ? [...recipe, "graph"] : []));
    const wiring = wireEntityPlugins(
      {
        resolveScope: ({ workspaceId, principal, revision }) => ({
          graphId: workspaceId,
          subject: principal.id,
          revision,
        }),
      },
      enabled,
    );
    assert.equal(wiring.plugins.length, recipe.length);
    assert.deepEqual(new Set(wiring.providers.map(({ owner }) => owner)), new Set(recipe));
    assert.deepEqual(
      new Set(compositionPermissions(enabled)),
      new Set(recipe.flatMap((id) => [`${id}.read`, `${id}.write`])),
    );
  }
  assert.deepEqual(
    snapshot.plugins
      .filter(({ catalogService }) => catalogService)
      .map(({ id }) => id)
      .sort(),
    ["block", "data-collection", "data-query", "saved-view", "statement"],
  );
});
