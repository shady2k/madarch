import { searchProps } from "../plugins/ui/shell/src/search-props.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { workspaceUiPlugins } from "../apps/madarch/src/web-plugins.ts";
import { OBJECT_STATUS_VARIANTS, TABLE_CONFIG } from "../apps/madarch/src/web-view-config.ts";
import { readSidebarConfig } from "../plugins/nav/sidebar/src/areas.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { PRODUCT_MANAGEMENT_PRESET } from "../plugins/preset/product-management/src/index.ts";
import { uiPlugin, type UiModule, type UiToken } from "../packages/contracts/ui/src/index.ts";

const { views } = PRODUCT_MANAGEMENT_PRESET;
const EXPECTED_NODE_PROPS = {
  home: views.home,
  glossary: { glossary: views.glossary },
  automations: { automations: views.automations },
  "object-page": {
    evidencePanel: views.evidencePanel,
    statusVariants: OBJECT_STATUS_VARIANTS,
    statusField: TABLE_CONFIG.statusField,
    presentation: views.catalog.presentation,
    collections: views.catalog.collections,
  },
  sources: views.sources,
  catalog: { catalog: views.catalog },
};

function assertPageMeta(name: string, page: Extract<UiModule, { slot: "page" }>) {
  if (name === "glossary") {
    assert.equal(page.pageId, views.glossary.pageId);
    assert.deepEqual(page.page.route, views.glossaryPage.route);
    assert.deepEqual(page.page.nav, { icon: "book-open", section: "top" });
  }
  if (name === "automations") {
    assert.deepEqual(page.page.nav, {
      icon: "activity",
      section: "bottom",
      anyOperation: ["automation.rule.list"],
    });
  }
}

void test("workspace page nodes carry the serializable preset bindings", async () => {
  const { plugins, slots, grants } = workspaceUiPlugins();
  const kernel = createKernel({
    plugins,
    grants: Object.fromEntries(Object.entries(grants).filter(([name]) => name !== "web")),
  });
  await kernel.start();
  try {
    const navPages: { pageId: string; href: string; page: Extract<UiModule, { slot: "page" }>["page"] }[] = [];
    for (const [name, expected] of Object.entries(EXPECTED_NODE_PROPS)) {
      const token = slots.find((s) => s.name === "view." + name);
      assert.ok(token);
      await kernel.use(token, (value) => {
        const modules: readonly UiModule[] = Array.isArray(value) ? value : [value];
        const page = modules.find((m) => m.slot === "page");
        assert.ok(page);
        if (page.page.route?.prefix)
          navPages.push({ pageId: page.pageId, href: `#${page.page.route.prefix}`, page: page.page });
        assert.deepEqual(page.page.nodes[0]?.props, expected);
        assertPageMeta(name, page);
      });
    }
    const sidebar = readSidebarConfig(navPages);
    assert.equal(sidebar.presentation?.namespace, views.catalog.presentation.namespace);
    assert.equal(sidebar.operationAreas.get("task.list"), "tasks");
    assert.equal(sidebar.operationAreas.get("file.list"), "code");
    assert.equal(sidebar.operationAreas.get("state-event.list"), "architecture");
    assert.equal(sidebar.operationAreas.get("acceptance-criterion.list"), "requirements");
    assert.equal(sidebar.operationAreas.get("ci-job.list"), "infrastructure");
    assert.equal(sidebar.operationAreas.get("commit.list"), "code");
    assert.ok(sidebar.standaloneCollections.has("glossary-term.list"));
    assert.equal(sidebar.pageCountOps.glossary, "glossary-term.list");
  } finally {
    await kernel.stop();
  }
});
void test("the catalog assigns each product entity to exactly one area", () => {
  const memberships: readonly string[] = views.catalog.areas.flatMap(({ sections }) =>
    Object.values<readonly string[]>(sections).flat(),
  );
  for (const { listOperation } of PRODUCT_MANAGEMENT_PRESET.sections) {
    assert.equal(memberships.filter((op) => op === listOperation).length, 1, listOperation);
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
  assert.ok(list("state-machine.list"));
  assert.ok(list("runtime-scenario.list"));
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
    [["default_branch", "tree_snapshot"]],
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

const token: UiToken = { name: "test.page", version: "1.0.0" };
const original = {
  slot: "page",
  version: "1.0.0",
  pageId: "original",
  page: {
    id: "original",
    nav: { icon: "book-open", section: "top" },
    route: { prefix: "old", arity: 2 },
    nodes: [{ instanceId: "main", componentId: "test.component" }],
  },
} as const;

void test("page overrides preserve navigation and route fields supplied by the page", async () => {
  const plugin = uiPlugin(token, original).withNodeProps(
    "test.component",
    { value: 1 },
    {
      id: "updated",
      nav: { hidden: true },
      route: { prefix: "new" },
    },
  );
  const kernel = createKernel({ plugins: [plugin], grants: { [token.name]: { read: [], provide: [token] } } });
  await kernel.start();
  try {
    await kernel.use(token, (value) => {
      assert.deepEqual(value, [
        {
          ...original,
          pageId: "updated",
          page: {
            id: "updated",
            nav: { icon: "book-open", section: "top", hidden: true },
            route: { prefix: "new", arity: 2 },
            nodes: [{ ...original.page.nodes[0], props: { value: 1 } }],
          },
        },
      ]);
    });
  } finally {
    await kernel.stop();
  }
});

void test("the preset declares the operation names and statement coordinates used by the profile views", () => {
  assert.equal(views.glossary.createHintKey, "create-hint");
  assert.deepEqual(views.glossary.operations, {
    list: "glossary-term.list",
    schema: "glossary-term.schema",
    get: "glossary-term.get",
    create: "glossary-term.create",
  });
  assert.deepEqual(views.automations.operations, {
    rule: {
      list: "automation.rule.list",
      create: "automation.rule.create",
      update: "automation.rule.update",
      delete: "automation.rule.delete",
    },
    run: { list: "automation.run.list", start: "automation.run.start", cancel: "automation.run.cancel" },
  });
});

void test("the preset declares evidence operations, statement coordinates and labels", () => {
  assert.deepEqual(views.evidencePanel, {
    operations: {
      page: "statement.page",
      dependents: "statement.dependents",
      get: "statement.get",
      excerpt: "source.excerpt",
    },
    relation: { id: "grounded-in", direction: "forward" },
    fields: {
      page: "page",
      name: "name",
      section: "section",
      text: "text",
      staleReason: "staleReason",
      acceptance: "acceptance",
      freshness: "freshness",
      availability: "availability",
      support: "support",
      language: "language",
      version: "version",
      author: "author",
    },
    excerptFields: { path: "path", content: "content", lines: "lines", commitSha: "commitSha" },
    localeOperation: "statement.list",
    section: "overview",
    markers: { proposed: "proposed", stale: "stale", missing: "missing", unknown: "unknown" },
  });
});
