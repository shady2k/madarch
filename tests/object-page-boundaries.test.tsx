import { afterEach, expect, test } from "bun:test";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import {
  targetHref,
  targetKey,
  type UiActiveTab,
  type UiComponentContext,
  type UiAlertProps,
  type UiTabsProps,
} from "../packages/contracts/ui/src/index.ts";
import { fixtureProps, fixtureUiContext } from "../test-support/ui-fixture-component.ts";
import {
  entityTestOperations,
  defineEntityTestOperation,
  entityDetailReply,
} from "../test-support/entity-test-operations.ts";
import { runUiArchitecture } from "../gates/ui-architecture.ts";
import { runUiImportBoundary } from "../gates/ui-import-boundary.ts";
import { runUiKitReuse } from "../gates/ui-kit-reuse.ts";
import { parseWorkspaceHash } from "../plugins/interface/web/src/workspace-hash.ts";
import ObjectPage from "../plugins/page/object/src/browser.tsx";
import { OpenPageTabs } from "../plugins/ui/shell/src/page-tabs.tsx";

if (typeof document === "undefined") GlobalRegistrator.register();

const roots: ReturnType<typeof createRoot>[] = [];
afterEach(() => {
  while (roots.length) roots.pop()?.unmount();
  document.body.innerHTML = "";
});

const flush = () => new Promise((r) => setTimeout(r, 30));
const milestoneSchema = entityTestOperations("milestone").schema;
const milestoneGet = defineEntityTestOperation("milestone.get", entityDetailReply);

function withTempRepo<T>(files: Readonly<Record<string, string>>, run: (dir: string) => T): T {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-obj-bound-"));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const full = path.join(dir, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
    }
    return run(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function makeTabsCtx(discoveryCurrent: boolean): UiComponentContext {
  return {
    ...fixtureUiContext(
      {
        "ui.tabs": fixtureProps<UiTabsProps>(({ items }) =>
          createElement(
            "div",
            { "data-testid": "tabs" },
            ...(items ?? []).map((it) => createElement("span", { key: it.id, "data-tab": it.id }, it.label)),
          ),
        ),
      },
      { instanceId: "tabs-1", componentId: "ui.shell" },
    ),
    discoveryCurrent,
  };
}

function tabFor(id: string, space: string, title: string): UiActiveTab {
  const target = { kind: "object" as const, ref: { entityKind: "milestone", id } };
  return { key: targetKey(target, space), target, href: targetHref(target), title };
}

function mountHost() {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);
  return { host, root };
}

test("OpenPageTabs never leaks inactive or active object titles across workspace switches or access revocation", async () => {
  const { host, root } = mountHost();
  const [t1, t2] = [tabFor("ms-1", "1", "Secret Alpha"), tabFor("ms-2", "1", "Secret Beta")];
  const titles = { [t1.key]: "Secret Alpha", [t2.key]: "Secret Beta" };
  const renderTabs = (cur: boolean, tab: UiActiveTab, map: Readonly<Record<string, string>>) => {
    const id = tab.target.kind === "object" ? tab.target.ref.id : "";
    root.render(
      createElement(OpenPageTabs, {
        context: makeTabsCtx(cur),
        route: ["object", "milestone", id],
        activeTab: tab,
        pageTitles: map,
      }),
    );
  };

  renderTabs(true, t1, titles);
  await flush();
  renderTabs(true, t2, titles);
  await flush();
  expect(host.textContent).toContain("Secret Alpha");
  expect(host.textContent).toContain("Secret Beta");

  renderTabs(true, t2, { [t2.key]: "Secret Beta" });
  await flush();
  expect(host.textContent).not.toContain("Secret Alpha");
  expect(host.textContent).toContain("ms-1");

  renderTabs(false, t2, {});
  await flush();
  expect(host.textContent).not.toContain("Secret Beta");
  renderTabs(true, tabFor("ms-2", "2", "ms-2"), {});
  await flush();
  expect(host.textContent).not.toContain("Secret Alpha");
  expect(host.textContent).not.toContain("Secret Beta");
});

function makeBlockErrorOps(): OperationDescriptor[] {
  return [
    {
      name: "milestone.list",
      owner: "milestone",
      description: "list",
      entityKind: "milestone",
      collection: {
        space: "work",
        label: "Milestones",
        columns: ["name"],
        schemaOperation: "milestone.schema",
        detail: { operation: "milestone.get", idField: "id", inputField: "id", entityField: "entity" },
      },
    },
    { name: milestoneSchema.name, owner: "milestone", description: "schema", entityKind: "milestone" },
    { name: milestoneGet.name, owner: "milestone", description: "get", entityKind: "milestone" },
    {
      name: "block.list-by-owner",
      owner: "block",
      description: "blocks",
      entityKind: "doc.block",
      objectRole: "blocks",
    },
  ];
}

function makeBlockErrorCtx(): UiComponentContext {
  return {
    ...fixtureUiContext(
      {
        "ui.alert": fixtureProps<UiAlertProps>((p) =>
          createElement("div", { role: "alert" }, typeof p.children === "string" ? p.children : ""),
        ),
      },
      {
        instanceId: "obj-err",
        componentId: "page.object",
        operations: makeBlockErrorOps(),
      },
      () => null,
    ),
    activeTarget: { kind: "object", ref: { entityKind: "milestone", id: "ms-1" } },
    invoke: (name) => {
      if (name === milestoneSchema.name) {
        return Promise.resolve({
          entityType: "milestone",
          kind: "milestone",
          titleField: "name",
          fieldRules: { name: { type: "text" } },
          presentation: { version: "1.0.0", acceptsBlocks: true, bodyFields: [] },
        });
      }
      if (name === milestoneGet.name) {
        return Promise.resolve({ entity: { id: "ms-1", entityType: "milestone", name: "M1", version: 1 } });
      }
      return Promise.reject(new Error("Graph pagination limit exceeded"));
    },
  };
}

test("ObjectPage surfaces an explicit error alert when block.list-by-owner fails instead of an empty body", async () => {
  const { host, root } = mountHost();
  root.render(createElement(ObjectPage, { context: makeBlockErrorCtx() }));
  await flush();
  await flush();
  expect(host.querySelector("[role='alert']")).not.toBeNull();
});

test("parseWorkspaceHash is single authoritative parser and rejects invalid ?view= on system pages", () => {
  expect(parseWorkspaceHash("#page/home?view=%E0%A4%A")).toEqual({
    rawHash: "#page/home?view=%E0%A4%A",
    route: [],
    malformed: true,
  });
  expect(parseWorkspaceHash("#page/home?view=").malformed).toBe(true);
  expect(parseWorkspaceHash("#object/milestone/ms-1?view=v1").target).toEqual({
    kind: "object",
    ref: { entityKind: "milestone", id: "ms-1" },
    view: "v1",
  });
});

interface DcRule {
  readonly name: string;
  readonly from: { readonly path?: string };
  readonly to: { readonly pathNot?: string };
}

const matchesPattern = (pattern: string | undefined, value: string) => new RegExp(pattern ?? "^$").test(value);

test("dependency-cruiser allows contract-object only in plugins/page/object, not sibling plugins", () => {
  const req = createRequire(import.meta.url);
  const dc = req("../.dependency-cruiser.cjs") as { readonly forbidden: readonly DcRule[] };
  const viewRule = dc.forbidden.find((r) => r.name === "ui-view-boundary");
  const pageRule = dc.forbidden.find((r) => r.name === "page-object-boundary");
  expect(matchesPattern(viewRule?.from.path, "plugins/page/home/src/browser.tsx")).toBe(true);
  expect(matchesPattern(viewRule?.to.pathNot, "packages/contracts/object/src/index.ts")).toBe(false);
  expect(matchesPattern(pageRule?.from.path, "plugins/page/object/src/model.ts")).toBe(true);
  expect(matchesPattern(pageRule?.to.pathNot, "packages/contracts/object/src/index.ts")).toBe(true);
});

test("negative boundary checks: raw UI element, ui-primitives bypass, and renderer page registration", () => {
  const rawUi = withTempRepo(
    { "plugins/page/object/src/bad.tsx": `export default () => <button type="button">Raw</button>;\n` },
    runUiArchitecture,
  );
  expect(rawUi.some((v) => v.rule === "ui-arch/raw-ui-element")).toBe(true);
  const prim = withTempRepo(
    { "plugins/page/object/src/bad.ts": `import { x } from "@madarch/ui-primitives";\nexport const y = x;\n` },
    runUiImportBoundary,
  );
  expect(prim.some((v) => v.rule === "ui-arch/import-boundary")).toBe(true);
  const rendererPage = withTempRepo(
    {
      "plugins/renderer/markdown/src/bad.ts": `import { uiPlugin } from "@madarch/contract-ui";\nexport const p = uiPlugin({ name: "r", version: "1.0.0" }, [{ slot: "page", version: "1.0.0", pageId: "x", page: { id: "x", title: "X" } }]);\n`,
    },
    runUiKitReuse,
  );
  expect(rendererPage.some((v) => v.rule === "ui-arch/unapproved-ui-plugin")).toBe(true);
});
