import { readHost } from "../apps/madarch/src/host.ts";
import { createWorkspaceStore } from "../plugins/platform/workspace/src/store.ts";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { operations } from "../packages/contracts/operations/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createWorkspace, workspaceOperations } from "../plugins/platform/workspace/src/index.ts";
import { marketplaceCatalog } from "../packages/contracts/marketplace/src/index.ts";

const builtin = () => ({
  templates: [
    {
      id: "dev-workspace",
      builtin: true,
      plugins: [],
      kind: "template" as const,
      source: "builtin",
      title: "Dev Workspace",
      description: "",
      category: "preset",
      packageName: "@madarch/plugin-dev-workspace",
    },
  ],
  plugins: [],
});

function makeKernel(
  workspace: ReturnType<typeof createWorkspace>,
  setRevoke: (dispose: () => void | Promise<void>) => void,
) {
  return createKernel({
    plugins: [
      {
        manifest: { id: "catalog", requires: [], provides: [marketplaceCatalog.name] },
        setup(ctx) {
          setRevoke(ctx.provide(marketplaceCatalog, { builtin, catalog: () => Promise.resolve(builtin()) }));
        },
      },
      workspace.plugin,
      createOperations({
        host: readHost({}, true),
        providers: [{ token: workspaceOperations, owner: "workspace", prefix: "workspace" }],
      }),
    ],
    grants: {
      catalog: { provide: [marketplaceCatalog.name] },
      workspace: { read: [marketplaceCatalog.name], provide: [workspaceOperations.name] },
      operations: { read: [workspaceOperations.name], provide: [operations.name] },
    },
  });
}

void test("workspace composition rejects a revoked marketplace catalog before persisting", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-ws-no-catalog-"));
  const storeFile = path.join(dir, "workspaces.json");
  const workspace = createWorkspace({ stateFile: storeFile, available: new Set(["dev-workspace"]) });
  let revoke: (() => void | Promise<void>) | undefined;
  const kernel = makeKernel(workspace, (dispose) => {
    revoke = dispose;
  });
  try {
    await kernel.start();
    await kernel.use(operations, async (ops) => {
      await ops.invoke("workspace.create", { name: "Allowed", template: "dev-workspace" });
      assert.ok(revoke);
      await revoke();
      await assert.rejects(
        ops.invoke("workspace.create", { name: "Denied", template: "dev-workspace" }),
        /Operation failed/,
      );
    });
    assert.deepEqual(
      createWorkspaceStore(storeFile)
        .list()
        .map((record) => record.id),
      ["allowed"],
    );
  } finally {
    await kernel.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
