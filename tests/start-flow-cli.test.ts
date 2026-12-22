import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { CLI_PROCESS_TIMEOUT_MS, cliTest, serveTest, waitForServerUrl } from "./cli-timeout.ts";

const makeTempDir = (prefix: string): string => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

async function verifyOnboarding(url: string): Promise<void> {
  const ui = (await (await fetch(`${url}/api/ui`)).json()) as {
    slot: string;
    version: string;
    url: string;
    pageId?: string;
    componentId?: string;
  }[];
  const onboarding = ui.find((item) => item.slot === "page" && item.pageId === "onboarding");
  assert.equal(onboarding?.version, "1.0.0");
  assert.equal((await fetch(`${url}${onboarding.url}`)).status, 200);
  const component = ui.find((item) => item.slot === "component" && item.componentId === "view.onboarding");
  assert.equal(component?.version, "1.0.0");
  assert.equal((await fetch(`${url}${component.url}`)).status, 200);
}

serveTest("apps/madarch declares bin.madarch, starts local server without serve, and exposes onboarding", async () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve("apps/madarch/package.json"), "utf8")) as {
    bin?: Record<string, string>;
  };
  assert.equal(pkg.bin?.madarch, "./src/main.ts");
  assert.equal(
    spawnSync(process.execPath, ["apps/madarch/src/main.ts", "serve", "--help"], {
      encoding: "utf8",
      timeout: CLI_PROCESS_TIMEOUT_MS,
    }).status,
    0,
  );
  const dir = makeTempDir("madarch-srv-");
  try {
    await withServer(
      dir,
      17931,
      async (url) => {
        const opsBefore = await names(url);
        assert.ok(opsBefore.includes("workspace.create") && opsBefore.includes("marketplace.list"));
        assert.ok(!opsBefore.includes("workspace.update-plugins"));
        await verifyOnboarding(url);
        await call(url, "workspace.create", { name: "First Run" });
        assert.ok((await names(url)).includes("workspace.update-plugins"));
        await call(url, "workspace.create", { name: "Product", template: "product-management" }, 422);
        const state = (await call(url, "workspace.list", {})) as { activeWorkspaceId: string; workspaces: unknown[] };
        assert.equal(state.activeWorkspaceId, "first-run");
        assert.equal(state.workspaces.length, 1);
      },
      "none",
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function withServer(
  dir: string,
  port: number,
  run: (url: string) => Promise<void>,
  graph = "memory",
  pgUrl?: string,
): Promise<void> {
  const url = `http://127.0.0.1:${String(port)}`;
  const env: NodeJS.ProcessEnv = { ...process.env, MADARCH_HOME: dir, MADARCH_WEB_PORT: String(port) };
  env.MADARCH_GRAPH = graph;
  env.MADARCH_PG_URL = pgUrl;
  delete env.MADARCH_HOST_ACCESS;
  const child = spawn(process.execPath, ["apps/madarch/src/main.ts", "--no-open"], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (part: string) => {
    stderr += part;
  });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  try {
    assert.ok((await waitForServerUrl(child, url)).includes(url), stderr);
    await run(url);
  } finally {
    child.kill("SIGTERM");
    await exited;
  }
}

async function call(url: string, name: string, input: unknown, expected = 200): Promise<unknown> {
  const response = await fetch(`${url}/api/operations/invoke?name=${name}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-madarch-request": "invoke" },
    body: JSON.stringify(input),
  });
  const body: unknown = await response.json();
  assert.equal(response.status, expected, `${name}: ${JSON.stringify(body)}`);
  return (body as { value?: unknown }).value;
}

async function names(url: string): Promise<string[]> {
  return (await (await fetch(`${url}/api/operations`)).json()) as string[];
}

serveTest("serve changes and restores workspace operation availability without discarding graph data", async () => {
  const dir = makeTempDir("madarch-composition-");
  try {
    await withServer(dir, 17932, async (url) => {
      await call(url, "workspace.create", { name: "Blank" });
      assert.ok(!(await names(url)).includes("graph.read"));
      assert.ok(!(await names(url)).includes("task.list"));
      await call(url, "workspace.create", { name: "Product", template: "product-management" });
      assert.ok((await names(url)).includes("task.list"));
      assert.ok((await names(url)).includes("requirement.list"));
      await call(url, "task.create", { requestId: "task-1", title: "Keep this task" });
      await Promise.all([
        call(url, "workspace.update-plugins", { disable: ["task"] }),
        call(url, "workspace.update-plugins", { disable: ["adr"] }),
      ]);
      const disabled = await names(url);
      assert.ok(!disabled.includes("task.list") && !disabled.includes("adr.list"));
      await call(url, "workspace.update-plugins", { enable: ["task"] });
      const tasks = (await call(url, "task.list", {})) as { items: { title: string }[] };
      assert.deepEqual(
        tasks.items.map(({ title }) => title),
        ["Keep this task"],
      );
      await call(url, "workspace.open", { workspaceId: "blank" });
      assert.ok(!(await names(url)).includes("task.list"));
      await call(url, "workspace.open", { workspaceId: "product" });
      assert.ok((await names(url)).includes("task.list"));
    });
    await withServer(dir, 17932, async (url) => {
      const restored = await names(url);
      assert.ok(restored.includes("task.list") && !restored.includes("adr.list"));
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

serveTest("serve restores legacy marketplace template members and persists explicit disables", async () => {
  const dir = makeTempDir("madarch-legacy-composition-");
  try {
    fs.writeFileSync(
      path.join(dir, "workspaces.json"),
      JSON.stringify({
        lastWorkspaceId: "old",
        workspaces: [{ id: "old", name: "Old", template: "product-management", plugins: ["product-management"] }],
      }),
    );
    await withServer(dir, 17933, async (url) => {
      const restored = await names(url);
      for (const op of ["graph.read", "task.list", "requirement.list"]) assert.ok(restored.includes(op));
      await call(url, "workspace.update-plugins", { enable: ["task"], disable: ["task"] }, 422);
      await call(url, "workspace.update-plugins", { disable: ["task"] });
      assert.ok(!(await names(url)).includes("task.list"));
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function createEntity(url: string, name: string, input: unknown): Promise<string> {
  const receipt = (await call(url, name, input)) as { outcome: string; value: { entity: { id: string } } };
  assert.equal(receipt.outcome, "committed");
  return receipt.value.entity.id;
}

serveTest("product-management components keep their service owner after disabling service", async () => {
  const dir = makeTempDir("madarch-owner-");
  const pgUrl = process.env.MADARCH_TEST_PG_URL;
  const serve = (run: (url: string) => Promise<void>) => withServer(dir, 17934, run, pgUrl ? "" : "memory", pgUrl);
  const workspace = path.basename(dir).toLowerCase();
  const component = (title: string, ownerId: string) => ({ requestId: title, title, componentKind: "plugin", ownerId });
  const state = { ownerId: "", componentId: "" };
  const verify = async (url: string) => {
    assert.ok(!(await names(url)).includes("service.create"));
    const detail = (await call(url, "component.get", { id: state.componentId })) as { entity: { id: string } };
    assert.equal(detail.entity.id, state.componentId);
    await createEntity(url, "component.create", component("Second component", state.ownerId));
  };
  try {
    await serve(async (url) => {
      await call(url, "workspace.create", { name: workspace, template: "product-management" });
      assert.ok((await names(url)).includes("service.create"), "The template must enable service.create");
      state.ownerId = await createEntity(url, "service.create", { requestId: "owner", name: "Core" });
      const wrongKind = await createEntity(url, "task.create", { requestId: "task", title: "Not a service" });
      await call(url, "component.create", component("Wrong kind", wrongKind), 422);
      state.componentId = await createEntity(url, "component.create", component("First component", state.ownerId));
      await call(url, "workspace.create", { name: `${workspace}-other`, template: "product-management" });
      await call(url, "component.create", component("Foreign owner", state.ownerId), 422);
      await call(url, "workspace.open", { workspaceId: workspace });
      await call(url, "workspace.update-plugins", { disable: ["service"] });
      if (!pgUrl) await verify(url);
    });
    if (pgUrl) await serve(verify);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

cliTest("CLI can create either preset when the environment selects the other", () => {
  const dir = makeTempDir("madarch-cli-composition-");
  try {
    const templates = ["dev-workspace", "product-management"];
    for (const template of templates) {
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        MADARCH_HOME: dir,
        MADARCH_GRAPH: "memory",
        MADARCH_TEMPLATE: templates.find((id) => id !== template),
        MADARCH_HOST_ACCESS: JSON.stringify({
          principal: { id: "local" },
          revision: "1",
          permissions: ["workspace.write"],
        }),
      };
      delete env.MADARCH_PG_URL;
      const input = JSON.stringify({ name: template, template });
      const result = spawnSync(process.execPath, ["apps/madarch/src/main.ts", "invoke", "workspace.create", input], {
        env,
        encoding: "utf8",
        timeout: CLI_PROCESS_TIMEOUT_MS,
      });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(result.stdout, /"outcome":"committed"/);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
