import { checkWorkspacePolicy } from "../gates/workspace-policy.ts";
import { assertPass, assertRule, withTempDir } from "./harness.ts";

export function runWorkspacePolicyFixtures(): void {
  const graph = "plugins/data/graph/package.json";
  const storage = "plugins/storage/graph/package.json";
  const source = "plugins/platform/marketplace/src/index.ts";
  const manifest = (id: string) => JSON.stringify({ madarch: { id } });
  const base = { [graph]: manifest("graph"), [storage]: manifest("graph-storage-postgres") };

  withTempDir({ ...base, [source]: 'export const catalog = { id: "graph" };' }, (root) => {
    assertPass(checkWorkspacePolicy(root), "Unique catalog IDs and read-only marketplace");
  });
  withTempDir({ ...base, [storage]: manifest("graph") }, (root) => {
    assertRule(checkWorkspacePolicy(root), "catalog/unique-id", storage, 1, "Duplicate graph ID");
  });
  withTempDir({ ...base, [storage]: JSON.stringify({ name: "graph" }) }, (root) => {
    assertRule(checkWorkspacePolicy(root), "catalog/explicit-id", storage, 1, "No implicit directory ID");
  });
  const examples = [
    ['import type { WorkspaceStore } from "../../workspace/src/store.ts";', "workspace/store-boundary"],
    ['export type * from "@madarch/plugin-workspace";', "workspace/store-boundary"],
    ['type Store = import("../../workspace/src/store.ts").WorkspaceStore;', "workspace/store-boundary"],
    ['const patch = (store) => store["updatePlugins"]("a", {});', "workspace/store-boundary"],
    ['const enable = (ops) => ops.invoke("workspace.update-plugins", {});', "workspace/marketplace-write"],
    ['const settings = (ops) => ops.invoke("workspace.update-settings", {});', "workspace/marketplace-write"],
  ];
  for (const [code, rule] of examples) {
    if (!code || !rule) throw new Error("Invalid workspace fixture");
    withTempDir({ ...base, [source]: code }, (root) => {
      assertRule(checkWorkspacePolicy(root), rule, source, 1, code);
    });
  }
  runAppAndTemplateFixtures();
  console.log("12 workspace policy fixtures passed");
}

function runAppAndTemplateFixtures(): void {
  const app = "apps/madarch/src/start-flow.ts";
  const preset = "plugins/preset/product/package.json";
  const files = {
    [app]: 'import { createWorkspace } from "@madarch/plugin-workspace";',
    [preset]: JSON.stringify({ madarch: { id: "product", plugins: ["graph"] } }),
  };
  withTempDir(files, (root) => {
    assertPass(checkWorkspacePolicy(root), "Public workspace API and explicit template");
  });
  withTempDir(
    {
      ...files,
      [app]:
        'import { createWorkspaceStore } from "@madarch/plugin-workspace";\nconst apply = (store) => store.updatePlugins("a", {});',
    },
    (root) => {
      const violations = checkWorkspacePolicy(root);
      assertRule(violations, "workspace/store-boundary", app, 1, "Import private store factory through public entry");
      assertRule(violations, "workspace/store-boundary", app, 2, "Application bypasses workspace");
    },
  );
  withTempDir(
    { ...files, [preset]: JSON.stringify({ madarch: { id: "product", plugins: ["graph", " graph "] } }) },
    (root) => {
      assertRule(checkWorkspacePolicy(root), "catalog/template-members", preset, 1, "Duplicate template member");
    },
  );
}
