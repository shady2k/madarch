import "./dom.ts";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import type { UiComponentContext, UiModule, UiReactComponent } from "../packages/contracts/ui/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import { createMilestoneUi } from "../plugins/entity/milestone/src/index.ts";
import { createPersonUi } from "../plugins/entity/person/src/index.ts";
import { createTaskUi } from "../plugins/entity/task/src/index.ts";
import { createHome } from "../plugins/page/home/src/index.ts";
import { createLogs } from "../plugins/page/logs/src/index.ts";
import { isSafeReturnHref, returnHref } from "../plugins/page/object/src/return-href.ts";
import { createOnboarding } from "../plugins/page/onboarding/src/index.ts";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import CardPlugin from "../plugins/ui/card/src/browser.tsx";
import RelationsView from "../plugins/ui/relations/src/browser.tsx";
import { createRelations } from "../plugins/ui/relations/src/index.ts";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function collectModules(plugin: Plugin): readonly UiModule[] {
  let mods: readonly UiModule[] = [];
  void plugin.setup({
    provide: (_t: unknown, v: unknown) => {
      mods = Array.isArray(v) ? (v as UiModule[]) : [v as UiModule];
    },
  } as never);
  return mods;
}

function makeRelationsCtx(unlinked: string[]): UiComponentContext {
  const lookup = createComponentLookup(
    new Map<string, { render: UiReactComponent; framework: "react" }>([
      ["ui.card", { render: CardPlugin, framework: "react" }],
      ["ui.badge", { render: BadgePlugin, framework: "react" }],
      ["ui.button", { render: ButtonPlugin as UiReactComponent, framework: "react" }],
    ]),
  );
  return {
    instanceId: "rel-ext",
    componentId: "ui.relations",
    operations: [],
    invoke: () => Promise.resolve({}),
    signal: new AbortController().signal,
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    component: lookup,
    props: {
      outgoingEdges: [
        {
          id: "e1",
          relationType: "dependsOn",
          targetId: "obj-2",
          targetTitle: "Target Object",
          targetHref: "#object/demo/obj-2",
          evidence: "verified in spec",
        },
      ],
      incomingEdges: [],
      canUnlink: true,
      onUnlink: (edge: { id: string }) => {
        unlinked.push(edge.id);
      },
      unlinkLabel: "Remove",
    },
  };
}

function makeReturnCtx(): UiComponentContext {
  return {
    instanceId: "obj-1",
    componentId: "page.object",
    operations: [
      {
        name: "data-query.list",
        owner: "data-query",
        entityKind: "view.query",
        description: "",
        collection: {
          space: "Views",
          label: "Queries",
          columns: ["title"],
          schemaOperation: "data-query.schema",
          detail: { operation: "data-query.get", idField: "id", inputField: "id" },
        },
      },
      { name: "data-query.schema", owner: "data-query", entityKind: "view.query", description: "" },
      { name: "data-query.get", owner: "data-query", entityKind: "view.query", description: "" },
    ],
    pages: [{ pageId: "catalog", href: "#catalog", page: { id: "catalog", route: { prefix: "catalog" }, nodes: [] } }],
    invoke: () => Promise.resolve({}),
    signal: new AbortController().signal,
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    component: () => () => null,
  };
}

void test("plugins/view directory is completely removed", () => {
  assert.equal(existsSync(join(import.meta.dir, "..", "plugins", "view")), false);
});

void test("ui.relations registers only a component without a route and accepts external data and actions", () => {
  const mods = collectModules(createRelations());
  assert.equal(mods.length, 1);
  assert.equal(mods[0]?.slot, "component");
  assert.equal(mods[0]?.slot === "component" ? mods[0].componentId : undefined, "ui.relations");

  const unlinked: string[] = [];
  let host: HTMLElement | undefined;
  void SharedReact.act(() => {
    host = mountReactComponent(RelationsView, makeRelationsCtx(unlinked));
  });
  assert.ok(host);
  const link = host.querySelector<HTMLAnchorElement>('a[href="#object/demo/obj-2"]');
  assert.equal(link?.textContent, "Target Object");
  assert.match(host.textContent, /verified in spec/);
  host.querySelector<HTMLButtonElement>("button")?.click();
  assert.deepEqual(unlinked, ["e1"]);
});

void test("tracker extensions are owned by milestone, task, and person plugins", () => {
  const msMods = collectModules(
    createMilestoneUi({ taskOperation: "task.list", stageOperation: "stage.list", titleFields: ["name"] }),
  );
  const taskMods = collectModules(createTaskUi());
  const personMods = collectModules(createPersonUi());
  assert.ok(msMods.some((m) => m.slot === "object-extension" && m.extensionId === "entity.milestone:work"));
  assert.ok(taskMods.some((m) => m.slot === "object-extension" && m.extensionId === "entity.task:move-stage"));
  assert.ok(personMods.some((m) => m.slot === "object-extension" && m.extensionId === "entity.person:tasks"));
  assert.equal(msMods.some((m) => m.slot === "page"), false);
  assert.equal(taskMods.some((m) => m.slot === "page"), false);
  assert.equal(personMods.some((m) => m.slot === "page"), false);
});

void test("system pages preserve logs/events registration and onboarding/home startup defaults", () => {
  const logMods = collectModules(createLogs());
  assert.ok(logMods.some((m) => m.slot === "page" && m.pageId === "logs"));
  assert.ok(logMods.some((m) => m.slot === "page" && m.pageId === "events"));

  const onboardPage = collectModules(createOnboarding()).find((m) => m.slot === "page");
  assert.equal(onboardPage?.slot === "page" ? onboardPage.page.defaultRoute?.priority : undefined, 10);

  const homePage = collectModules(createHome()).find((m) => m.slot === "page");
  assert.equal(homePage?.slot === "page" ? homePage.page.defaultRoute?.priority : undefined, 1);
});

void test("page.object returnHref preserves safe object/query return with params and rejects unsafe URLs", () => {
  const ctx = makeReturnCtx();
  assert.equal(isSafeReturnHref("#object/view.query/qry-glossary?q=term&offset=20", ctx), true);
  assert.equal(isSafeReturnHref("#catalog?area=domain", ctx), true);
  assert.equal(isSafeReturnHref("https://evil.test", ctx), false);
  assert.equal(isSafeReturnHref("#//evil", ctx), false);
  assert.equal(isSafeReturnHref("#collection/glossary-term.list", ctx), false);

  const prev = location.hash;
  try {
    location.hash = "#object/glossary-term/gt-1?return=%23object%2Fview.query%2Fqry-glossary%3Fq%3Dcore";
    assert.equal(returnHref(ctx), "#object/view.query/qry-glossary?q=core");
    location.hash = "#object/glossary-term/gt-1?return=https%3A%2F%2Fevil.test";
    assert.equal(returnHref(ctx), "#catalog");
  } finally {
    location.hash = prev;
  }
});
