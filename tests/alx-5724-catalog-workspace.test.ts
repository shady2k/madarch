import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { runtimePluginPolicy } from "../apps/madarch/src/plugin-policy.ts";
import { essentialUiIds, uiPluginIds } from "../apps/madarch/src/web-plugins.ts";
import { checkUiLoadingPolicy } from "../gates/ui-loading-policy.ts";
import { readBuiltinCatalog } from "../plugins/platform/marketplace/src/index.ts";
import { resolveComposition } from "../plugins/platform/workspace/src/composition.ts";
import { contractGraph, effectivePlugins, unmetContracts } from "../plugins/platform/workspace/src/plugin-policy.ts";
import { createMarketplaceStorage } from "../plugins/storage/marketplace/src/index.ts";

const REPO_ROOT = path.resolve(import.meta.dir, "..");

void test("page.catalog and its real contract dependencies stay active on legacy workspaces", () => {
  assert.equal(uiPluginIds.get("page.catalog"), "page.catalog");
  assert.ok(essentialUiIds.includes("page.catalog"), "essentialUiIds must include page.catalog");
  const policy = runtimePluginPolicy("postgres", true);
  assert.ok(policy.required.has("page.catalog"), "runtimePluginPolicy must require page.catalog when serving");

  const catalog = readBuiltinCatalog(path.join(REPO_ROOT, "plugins"), createMarketplaceStorage().storage);
  const graph = contractGraph(catalog);
  const catalogItem = catalog.plugins.find((item) => item.id === "page.catalog");
  assert.ok(catalogItem, "page.catalog must exist in the builtin catalog");
  const requiredNames = (catalogItem.requires ?? []).map((req) => req.name);
  assert.ok(requiredNames.includes("ui.page-loading"), "page.catalog must declare ui.page-loading requirement");

  // Simulate a legacy workspace that previously disabled page.catalog and its UI dependencies.
  const disabled = new Set(["page.catalog", "ui.page-loading", "ui.definition-list", ...requiredNames]);
  const active = effectivePlugins(["web", "i18n"], disabled, graph, policy);
  assert.ok(
    active.has("page.catalog"),
    "effectivePlugins must keep page.catalog active even if an existing workspace listed it as disabled",
  );
  assert.ok(
    active.has("ui.page-loading"),
    "effectivePlugins must keep ui.page-loading active when required by page.catalog",
  );
  const missing = unmetContracts(["page.catalog"], active, graph, policy);
  assert.deepEqual(
    missing,
    [],
    `page.catalog has unmet contracts after activating legacy workspace: ${missing
      .map((m) => `${m.dependent}->${m.contract.name}@${m.contract.version}`)
      .join(", ")}`,
  );
});

void test("ui-loading-policy reports zero violations including no deleted ui.skeleton references", () => {
  const violations = checkUiLoadingPolicy(REPO_ROOT);
  assert.deepEqual(
    violations,
    [],
    violations.map((v) => `[${v.rule}] ${v.file}:${String(v.line)} ${v.message}`).join("\n"),
  );
});

function loadCatalogSelection() {
  const policy = runtimePluginPolicy("postgres", true);
  const catalog = readBuiltinCatalog(path.join(REPO_ROOT, "plugins"), createMarketplaceStorage().storage);
  const available = new Set(catalog.plugins.map((item) => item.id));
  return { policy, catalog, selection: { catalog, available, policy } };
}

void test("diagram renderers use the same plugin IDs in the browser and workspace catalog", () => {
  const { catalog, policy } = loadCatalogSelection();
  const update = resolveComposition(
    { catalog, available: policy.available, policy },
    { plugins: [], disabledPlugins: ["mermaid", "archify"] },
    { enable: ["mermaid", "archify"], disable: [] },
  );
  const active = effectivePlugins(update.enable ?? [], new Set(update.disabledPlugins), contractGraph(catalog), policy);
  for (const id of ["mermaid", "archify"]) {
    assert.equal(uiPluginIds.get(`ui.renderer.${id}`), id);
    assert.ok(active.has(id));
  }
});

void test("resolveComposition rejects disabling ui.page-loading", () => {
  const { selection } = loadCatalogSelection();
  assert.throws(
    () =>
      resolveComposition(
        selection,
        { plugins: ["web", "i18n"], template: "product-management", disabledPlugins: [] },
        { enable: [], disable: ["ui.page-loading"] },
      ),
    /Cannot disable ui\.page-loading:.*requires contract/,
  );
  assert.throws(
    () =>
      resolveComposition(
        selection,
        {
          plugins: ["web", "i18n"],
          template: "product-management",
          disabledPlugins: ["page.catalog", "ui.page-loading"],
        },
        { enable: [], disable: ["ui.page-loading"] },
      ),
    /Cannot disable ui\.page-loading:.*requires contract/,
  );
});

void test("resolveComposition preserves page.catalog and ui.page-loading on unrelated legacy workspace update", () => {
  const { policy, catalog, selection } = loadCatalogSelection();
  const repaired = resolveComposition(
    selection,
    {
      plugins: ["web", "i18n"],
      template: "product-management",
      disabledPlugins: ["page.catalog", "ui.page-loading"],
    },
    { enable: [], disable: [] },
  );
  const graph = contractGraph(catalog);
  const active = effectivePlugins(repaired.enable ?? [], new Set(repaired.disabledPlugins ?? []), graph, policy);
  assert.ok(active.has("page.catalog"), "page.catalog stays active on legacy workspace update");
  assert.ok(active.has("ui.page-loading"), "ui.page-loading stays active on legacy workspace update");
});
