import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import type { UiModule } from "../packages/contracts/ui/src/index.ts";
import { runtimePluginPolicy } from "../apps/madarch/src/plugin-policy.ts";
import {
  essentialUiIds,
  uiPluginIds,
  workspaceUiContribution,
  workspaceUiPlugins,
} from "../apps/madarch/src/web-plugins.ts";
import { checkUiLoadingPolicy } from "../gates/ui-loading-policy.ts";
import { contractGraph, effectivePlugins } from "../plugins/platform/workspace/src/plugin-policy.ts";

const REPO_ROOT = path.resolve(import.meta.dir, "..");

async function collectCatalogModules(): Promise<UiModule[]> {
  const { plugins } = workspaceUiPlugins();
  const catalog = plugins.find((plugin) => plugin.manifest.id === "page.catalog");
  assert.ok(catalog, "page.catalog plugin must be registered in workspaceUiPlugins()");
  const modules: UiModule[] = [];
  await catalog.setup({
    provide: (_token: unknown, value: unknown) => {
      if (Array.isArray(value)) modules.push(...(value as UiModule[]));
    },
    get: () => undefined,
    onDispose: () => {},
  } as never);
  return modules.map((mod) => workspaceUiContribution(mod, "product-management"));
}

void test("page.catalog is protected as an essential UI plugin", () => {
  const id = uiPluginIds.get("page.catalog");
  assert.equal(id, "page.catalog");
  assert.ok(essentialUiIds.includes("page.catalog"), "essentialUiIds must include page.catalog");
  const policy = runtimePluginPolicy("postgres", true);
  assert.ok(policy.required.has("page.catalog"), "runtimePluginPolicy must require page.catalog when serving");

  const graph = contractGraph({ templates: [], plugins: [] });
  const active = effectivePlugins(["web", "i18n"], new Set(["page.catalog"]), graph, policy);
  assert.ok(
    active.has("page.catalog"),
    "effectivePlugins must keep page.catalog active even if an existing workspace listed it as disabled",
  );
});

void test("workspaceUiContribution provides page.catalog component, catalog page, and catalog.areas", async () => {
  const modules = await collectCatalogModules();
  const component = modules.find((mod) => mod.slot === "component" && mod.componentId === "page.catalog");
  const page = modules.find((mod) => mod.slot === "page" && mod.pageId === "catalog");
  assert.ok(component, "page.catalog component slot must be present");
  assert.ok(page && page.slot === "page", "catalog page slot must be present");
  const node = page.page.nodes.find((candidate) => candidate.componentId === "page.catalog");
  assert.ok(node, "catalog page must contain a page.catalog node");
  assert.equal(node.instanceId, "catalog-main");
  const catalog = (node.props as { catalog?: { areas?: readonly unknown[] } } | undefined)?.catalog;
  assert.ok(Array.isArray(catalog?.areas) && catalog.areas.length > 0, "catalog.areas must be populated");
});

void test("ui-loading-policy reports zero violations including no deleted ui.skeleton references", () => {
  const violations = checkUiLoadingPolicy(REPO_ROOT);
  assert.deepEqual(
    violations,
    [],
    violations.map((v) => `[${v.rule}] ${v.file}:${String(v.line)} ${v.message}`).join("\n"),
  );
});
