import { searchProps } from "../plugins/ui/shell/src/search-props.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { workspaceUiPlugins } from "../apps/madarch/src/web-plugins.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { PRODUCT_MANAGEMENT_PRESET } from "../plugins/preset/product-management/src/index.ts";
import type { UiModule } from "../packages/contracts/ui/src/index.ts";

const { views } = PRODUCT_MANAGEMENT_PRESET;
void test("workspace page nodes carry the serializable preset bindings", async () => {
  const { plugins, slots, grants } = workspaceUiPlugins();
  const kernel = createKernel({
    plugins,
    grants: Object.fromEntries(Object.entries(grants).filter(([name]) => name !== "web")),
  });
  await kernel.start();
  try {
    for (const [name, expected] of Object.entries({
      home: views.home,
      glossary: { glossary: views.glossary },
      automations: { automations: views.automations },
      "object-page": { evidencePanel: views.evidencePanel },
      sources: views.sources,
      catalog: { collections: views.collections, glossaryOperation: views.glossaryOperation },
    })) {
      const token = slots.find((s) => s.name === "view." + name);
      assert.ok(token);
      await kernel.use(token, (value) => {
        const modules: readonly UiModule[] = Array.isArray(value) ? value : [value];
        const page = modules.find((m) => m.slot === "page");
        assert.ok(page);
        assert.deepEqual(page.page.nodes[0]?.props, expected);
        if (name === "glossary") {
          assert.equal(page.pageId, views.glossary.pageId);
          assert.deepEqual(page.page.route, views.glossaryPage.route);
          assert.deepEqual(page.page.nav, views.glossaryPage.nav);
        }
        if (name === "automations") assert.deepEqual(page.page.nav, views.automationsPage.nav);
      });
    }
  } finally {
    await kernel.stop();
  }
});
void test("preset orders cards and binds filters, board, evidence, sources and glossary", () => {
  assert.deepEqual(JSON.parse(JSON.stringify(views)), views);
  const { sections, evidence } = views.home;
  assert.deepEqual(
    sections.map((s) => s.key),
    ["arch", "domains", "decisions", "questions", "work", "files"],
  );
  const items = sections.flatMap<(typeof sections)[number]["items"][number]>((s) => s.items);
  const list = (name: string) => items.find((i) => i.kind === "list" && i.operation === name);
  assert.deepEqual(
    items.find((i) => "query" in i),
    { kind: "link", operation: "task.list", labelKey: "board", query: { view: "board" } },
  );
  assert.deepEqual(list("milestone.list"), {
    operation: "milestone.list",
    kind: "list",
    input: { where: { status: "active" }, limit: 1 },
    fallbackInput: { limit: 1 },
  });
  assert.deepEqual(list("open-question.list"), {
    operation: "open-question.list",
    kind: "list",
    input: { where: { status: "open" } },
  });
  assert.equal(evidence.input.page, "home");
  assert.equal(evidence.section, "overview");
  assert.deepEqual(
    views.sources.sections.map((s) => s.referenceFields),
    [["default_branch", "tree_snapshot"], ["path"]],
  );
  assert.deepEqual(views.collections["glossary-term.list"].navigation, {
    pageId: "glossary",
    searchGroup: { key: "glossary", labelKey: "glossary" },
  });
});

void test("shell only forwards declared search bindings with an available operation and page", () => {
  const { collections, glossaryOperation } = views;
  const props = { collections, glossaryOperation };
  const operations = [
    { name: glossaryOperation, description: "", owner: "terms", collection: { space: "", label: "", columns: [] } },
  ];
  const catalog = {
    pageId: "catalog",
    href: "#catalog",
    page: { id: "catalog", nodes: [{ instanceId: "test", componentId: "test", props }] },
  };
  const pages = [catalog, { pageId: "glossary", href: "#glossary", page: { id: "glossary", nodes: [] } }];
  assert.deepEqual(searchProps({ pages, operations }), props);
  assert.deepEqual(searchProps({ pages, operations: [] }), { collections: {} });
  assert.deepEqual(searchProps({ pages: [catalog], operations }), { collections: {} });
  assert.throws(() => searchProps({ pages: [...pages, catalog], operations }), /Duplicate collection binding/);
});
