import { readHost } from "../apps/madarch/src/host.ts";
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
import { workspaceState } from "../packages/contracts/workspace-state/src/index.ts";
import { storageFixture } from "./storage-fixture.ts";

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
  host = readHost({}, true),
  read: readonly string[] = [marketplaceCatalog.name],
) {
  return createKernel({
    plugins: [
      {
        manifest: { id: "catalog", requires: [], provides: [marketplaceCatalog.name] },
        setup(ctx) {
          setRevoke(ctx.provide(marketplaceCatalog, { builtin, catalog: () => Promise.resolve(builtin()) }));
        },
      },
      storageFixture().workspaceStorage.plugin,
      workspace.plugin,
      createOperations({
        host,
        providers: [{ token: workspaceOperations, owner: "workspace", prefix: "workspace" }],
      }),
    ],
    grants: {
      catalog: { provide: [marketplaceCatalog.name] },
      "workspace-storage": { provide: ["workspace.state"] },
      workspace: { read: [workspaceState.name, ...read], provide: [workspaceOperations.name] },
      operations: { read: [workspaceOperations.name], provide: [operations.name] },
    },
  });
}

function makeCatalogKernel(storeFile: string, host: ReturnType<typeof readHost>) {
  const workspace = createWorkspace({
    stateFile: storeFile,
    storage: storageFixture().workspaceState,
    available: new Set(["dev-workspace"]),
    onActiveChange: ({ id }) => {
      host.setWorkspace(id, true);
    },
  });
  let revoke: (() => void | Promise<void>) | undefined;
  const kernel = makeKernel(
    workspace,
    (dispose) => {
      revoke = dispose;
    },
    host,
  );
  return { kernel, revoke: () => revoke };
}

void test("workspace composition rejects a revoked marketplace catalog before persisting", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-ws-no-catalog-"));
  const storeFile = path.join(dir, "workspaces.json");
  const { kernel, revoke } = makeCatalogKernel(storeFile, readHost({}, true));
  try {
    await kernel.start();
    await kernel.use(operations, async (ops) => {
      await ops.invoke("workspace.create", { name: "Allowed", template: "dev-workspace" });
      await ops.invoke("workspace.create", { name: "Current" });
      const before = fs.readFileSync(storeFile, "utf8");
      const dispose = revoke();
      assert.ok(dispose);
      await dispose();
      for (const [name, input] of [
        ["workspace.create", { name: "Denied", template: "dev-workspace" }],
        ["workspace.open", { workspaceId: "allowed" }],
        ["workspace.update-plugins", { template: "dev-workspace" }],
      ] as const)
        await assert.rejects(ops.invoke(name, input), /Operation failed/, name);
      assert.equal(fs.readFileSync(storeFile, "utf8"), before);
    });
  } finally {
    await kernel.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test("workspace admission requires the catalog read grant", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-ws-catalog-grant-"));
  const workspace = createWorkspace({
    stateFile: path.join(dir, "workspaces.json"),
    storage: storageFixture().workspaceState,
    available: new Set(),
  });
  const kernel = makeKernel(workspace, () => {}, readHost({}, true), []);
  try {
    await assert.rejects(kernel.start(), /marketplace.catalog/);
  } finally {
    await kernel.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
