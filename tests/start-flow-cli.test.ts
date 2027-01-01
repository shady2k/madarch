import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { z } from "zod";
import { graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import { graphOperation } from "../packages/contracts/graph/src/operations.ts";
import type { TypedOperation } from "../packages/contracts/operations/src/index.ts";
import { startOperations as start } from "../test-support/start-flow-operations.ts";
import {
  defineEntityTestOperation,
  entityDetailReply,
  entityWriteReply,
} from "../test-support/entity-test-operations.ts";
import { PRODUCT_MANAGEMENT_PRESET } from "../plugins/preset/product-management/src/index.ts";
import { CLI_PROCESS_TIMEOUT_MS, serveTest, waitForServerUrl } from "./cli-timeout.ts";

const itemPage = graphRow.and(z.object({ items: graphRow.array() }));
const createdEntity = entityWriteReply.and(z.object({ outcome: z.string() }));
const requirementCreate = defineEntityTestOperation("requirement.create", createdEntity);
const taskCreate = defineEntityTestOperation("task.create", createdEntity);
const componentCreate = defineEntityTestOperation("component.create", createdEntity);
const serviceCreate = defineEntityTestOperation("service.create", createdEntity);
const repositoryCreate = defineEntityTestOperation("repository.create", createdEntity);
const componentGet = defineEntityTestOperation("component.get", entityDetailReply);
const taskList = defineEntityTestOperation("task.list", z.object({ items: z.array(z.object({ title: z.string() })) }));
const taskLink = defineEntityTestOperation("task.relation.link", graphRow);
const taskRelations = defineEntityTestOperation(
  "task.relation.list",
  z.object({ items: z.array(z.object({ relationType: z.string() })) }),
);
const adrList = defineEntityTestOperation("adr.list", itemPage);
const requirementList = defineEntityTestOperation("requirement.list", itemPage);
const documentList = defineEntityTestOperation("document.list", itemPage);
const architectureList = defineEntityTestOperation("architecture-description.list", itemPage);
const fillProducers = defineEntityTestOperation(
  "fill.producers",
  z.object({ items: z.array(z.object({ id: z.string() })) }),
);
const translationRun = defineEntityTestOperation("translation.run", graphRow);
const taskTranslation = defineEntityTestOperation("task.translation.read", graphRow);
const automationStart = defineEntityTestOperation("automation.run.start", graphRow);
const workspacePluginList = defineEntityTestOperation(
  "workspace.plugins",
  z.object({
    plugins: z.array(
      z.object({
        id: z.string(),
        category: z.string(),
        enabled: z.boolean(),
        required: z.boolean(),
        requiredReason: z.object({ en: z.string(), ru: z.string() }).optional(),
        enables: z.array(z.string()),
        dependents: z.array(z.string()),
      }),
    ),
  }),
);
const uiEntries = z.array(
  z.object({
    slot: z.string(),
    version: z.string().optional(),
    url: z.string().optional(),
    pageId: z.string().optional(),
    componentId: z.string().optional(),
  }),
);

const makeTempDir = (prefix: string): string => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

async function verifyOnboarding(url: string): Promise<void> {
  const ui = await readUi(url);
  const onboarding = ui.find((item) => item.slot === "page" && item.pageId === "onboarding");
  assert.equal(onboarding?.version, "1.0.0");
  assert.ok(onboarding.url);
  assert.equal((await fetch(`${url}${onboarding.url}`)).status, 200);
  const component = ui.find((item) => item.slot === "component" && item.componentId === "page.onboarding");
  assert.equal(component?.version, "1.0.0");
  assert.ok(component.url);
  assert.equal((await fetch(`${url}${component.url}`)).status, 200);
}

serveTest("apps/madarch declares bin.madarch, starts local server without serve, and exposes onboarding", async () => {
  const pkg = z
    .object({ bin: z.record(z.string(), z.string()).optional() })
    .parse(JSON.parse(fs.readFileSync(path.resolve("apps/madarch/package.json"), "utf8")));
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
        assert.ok(opsBefore.includes(start.create.name) && opsBefore.includes(start.catalog.name));
        assert.ok(!opsBefore.includes(start.plugins.name));
        await verifyOnboarding(url);
        await call(url, start.create, { name: "First Run" });
        assert.ok((await names(url)).includes(start.plugins.name));
        await expectInvalid(url, start.create, { name: "Product", template: "product-management" });
        const state = await call(url, start.list, {});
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

async function postOperation(url: string, name: string, input: GraphRow, expected: number) {
  const query = new URLSearchParams({ name });
  const response = await fetch(`${url}/api/operations/invoke?${query}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-madarch-request": "invoke" },
    body: JSON.stringify(input),
  });
  const body = graphRow.parse(await response.json());
  assert.equal(response.status, expected, `${name}: ${JSON.stringify(body)}`);
  return body.value;
}

function call<Result>(
  url: string,
  operation: Pick<TypedOperation<GraphRow, Result>, "call">,
  input: GraphRow,
): Promise<Result> {
  return operation.call({ invoke: (name) => postOperation(url, name, input, 200) }, input);
}

async function expectInvalid(url: string, operation: { readonly name: string }, input: GraphRow): Promise<void> {
  await postOperation(url, operation.name, input, 422);
}

async function names(url: string): Promise<string[]> {
  return z.array(z.string()).parse(await (await fetch(`${url}/api/operations`)).json());
}

async function readUi(url: string) {
  return uiEntries.parse(await (await fetch(`${url}/api/ui`)).json());
}

async function verifyProductEntities(url: string) {
  const active = await names(url);
  for (const type of ["state-machine", "state-event", "acceptance-criterion", "test-result", "ci-job"]) {
    const create = defineEntityTestOperation(`${type}.create`, createdEntity);
    assert.ok(active.includes(create.name), type);
    const result = await call(url, defineEntityTestOperation(`${type}.list`, itemPage), {});
    assert.deepEqual(result.items, []);
  }
  assert.ok(!active.includes(documentList.name) && !active.includes(architectureList.name));
}

async function verifyProductComposition(url: string, stateDir: string) {
  const preset = PRODUCT_MANAGEMENT_PRESET;
  const catalog = await call(url, start.catalog, {});
  const template = catalog.templates.find(({ id }) => id === preset.id);
  assert.deepEqual(template?.plugins, preset.pluginIds);
  const state = z
    .object({ workspaces: z.array(z.object({ id: z.string(), plugins: z.array(z.string()) })) })
    .parse(JSON.parse(fs.readFileSync(path.join(stateDir, "workspaces.json"), "utf8")));
  const product = state.workspaces.find(({ id }) => id === "product");
  assert.ok(product);
  assert.deepEqual(new Set(product.plugins), new Set([preset.id, ...preset.pluginIds]));
  for (const { owner } of preset.plugins) assert.ok(product.plugins.includes(owner), `Missing preset plugin: ${owner}`);

  const [sources] = preset.views.sources.sections;
  await call(url, repositoryCreate, { requestId: "product-repo", name: "Product repository" });
  const listed = await call(url, defineEntityTestOperation(sources.operation, itemPage), {});
  assert.deepEqual(
    listed.items.map((item) => item[sources.titleField]),
    ["Product repository"],
  );
}

async function verifyGraphRetention(url: string) {
  const causeId = await createEntity(url, requirementCreate, {
    requestId: "task-cause",
    identifier: "FR-TASK-CAUSE",
    statement: "Task fixture requirement",
  });
  await call(url, taskCreate, { causeId, requestId: "task-1", id: "task-one", title: "Keep this task" });
  await call(url, taskCreate, { causeId, requestId: "task-2", id: "task-two", title: "Keep this dependency" });
  await call(url, taskLink, {
    requestId: "link",
    fromId: "task-one",
    toId: "task-two",
    relationType: "depends_on",
  });
  await Promise.all([call(url, start.plugins, { disable: ["task"] }), call(url, start.plugins, { disable: ["adr"] })]);
  const disabled = await names(url);
  assert.ok(!disabled.includes(taskList.name) && !disabled.includes(adrList.name));
  await call(url, start.plugins, { enable: ["task"] });
  const tasks = await call(url, taskList, {});
  assert.deepEqual(tasks.items.map(({ title }) => title).sort(), ["Keep this dependency", "Keep this task"]);
  const relations = await call(url, taskRelations, { entityId: "task-one" });
  assert.deepEqual(
    relations.items.map(({ relationType }) => relationType),
    ["depends_on"],
  );
}

serveTest("serve changes and restores workspace operation availability without discarding graph data", async () => {
  const dir = makeTempDir("madarch-composition-");
  try {
    await withServer(dir, 17932, async (url) => {
      await call(url, start.create, { name: "Blank" });
      assert.ok(!(await names(url)).includes(graphOperation.read.name));
      assert.ok(!(await names(url)).includes(taskList.name));
      await call(url, start.create, { name: "Product", template: "product-management" });
      assert.ok((await names(url)).includes(taskList.name));
      assert.ok((await names(url)).includes(requirementList.name));
      await verifyProductComposition(url, dir);
      await verifyProductEntities(url);
      await verifyGraphRetention(url);
      await call(url, start.open, { workspaceId: "blank" });
      assert.ok(!(await names(url)).includes(taskList.name));
      await call(url, start.open, { workspaceId: "product" });
      assert.ok((await names(url)).includes(taskList.name));
    });
    await withServer(dir, 17932, async (url) => {
      const restored = await names(url);
      assert.ok(restored.includes(taskList.name) && !restored.includes(adrList.name));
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
      for (const operation of [graphOperation.read, taskList, requirementList])
        assert.ok(restored.includes(operation.name));
      await expectInvalid(url, start.plugins, { enable: ["task"], disable: ["task"] });
      await call(url, start.plugins, { disable: ["task"] });
      assert.ok(!(await names(url)).includes(taskList.name));
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function workspacePlugins(url: string) {
  return (await call(url, workspacePluginList, {})).plugins;
}

async function verifyRequiredPlugins(url: string, initial: Awaited<ReturnType<typeof workspacePlugins>>) {
  for (const id of ["operations", "workspace", "marketplace", "web", "page.settings", "graph-memory"]) {
    const plugin = initial.find((p) => p.id === id);
    assert.ok(plugin?.required && plugin.enabled, id);
    assert.ok(plugin.requiredReason?.en && plugin.requiredReason.ru, id);
    await expectInvalid(url, start.plugins, { disable: [id] });
  }
}

async function verifyPluginMetadata(url: string) {
  const initial = await workspacePlugins(url);
  await verifyRequiredPlugins(url, initial);
  const byId = new Map(initial.map((plugin) => [plugin.id, plugin]));
  assert.equal(byId.get("task")?.category, "entities");
  assert.equal(byId.get("repo")?.category, "fill-and-sources");
  assert.equal(byId.get("theme-default")?.category, "interface-and-pages");
  assert.equal(byId.get("graph")?.category, "platform-and-storage");
  assert.ok(byId.get("task")?.enables.includes("graph"));
}

async function verifyOptionalToggles(url: string) {
  const producers = () => call(url, fillProducers, {});
  assert.ok((await producers()).items.some((p) => p.id === "repo"));
  assert.ok((await readUi(url)).some((p) => p.slot === "theme"));
  assert.ok((await names(url)).includes(translationRun.name));
  await call(url, start.plugins, { disable: ["repo", "theme-default", "translation"] });
  assert.ok(!(await producers()).items.some((p) => p.id === "repo"));
  assert.ok(!(await readUi(url)).some((p) => p.slot === "theme"));
  assert.ok(!(await names(url)).includes(taskTranslation.name));
  await call(url, start.plugins, { enable: ["repo", "theme-default"] });
  assert.ok((await producers()).items.some((p) => p.id === "repo"));
  assert.ok((await readUi(url)).some((p) => p.slot === "theme"));
  const disabled = await workspacePlugins(url);
  assert.equal(disabled.find((p) => p.id === "translation")?.enabled, false);
}

serveTest("serve manages optional plugins and protects the live workspace runtime", async () => {
  const dir = makeTempDir("madarch-plugin-controls-");
  try {
    await withServer(dir, 17937, async (url) => {
      await call(url, start.create, { name: "Managed" });
      await verifyPluginMetadata(url);
      await call(url, start.plugins, { enable: ["task"] });
      assert.ok((await names(url)).includes(taskList.name));
      assert.ok((await workspacePlugins(url)).find((p) => p.id === "graph")?.dependents.includes("task"));
      await expectInvalid(url, start.plugins, { disable: ["graph"] });
      assert.ok((await names(url)).includes(taskList.name));
      await verifyOptionalToggles(url);
      assert.ok(!(await names(url)).includes(translationRun.name));
    });
    await withServer(dir, 17937, async (url) => {
      assert.ok((await names(url)).includes(taskList.name));
      assert.ok(!(await names(url)).includes(translationRun.name));
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

if (process.env.MADARCH_TEST_PG_URL) {
  serveTest("PostgreSQL workspace protects storage and toggles automation and MCP", async () => {
    const dir = makeTempDir("madarch-pg-plugin-controls-");
    try {
      await withServer(
        dir,
        17938,
        async (url) => {
          await call(url, start.create, { name: path.basename(dir).toLowerCase() });
          const metadata = () => fetch(`${url}/.well-known/oauth-protected-resource`);
          assert.equal((await metadata()).status, 200);
          assert.ok((await names(url)).includes(automationStart.name));
          for (const id of ["postgres", "graph-storage-postgres", "automation-runtime"])
            await expectInvalid(url, start.plugins, { disable: [id] });
          await call(url, start.plugins, {
            disable: ["automation-runtime", "automation-operations", "mcp"],
          });
          assert.equal((await metadata()).status, 404);
          assert.ok(!(await names(url)).includes(automationStart.name));
          await call(url, start.plugins, { enable: ["automation-operations", "mcp"] });
          assert.equal((await metadata()).status, 200);
          assert.ok((await names(url)).includes(automationStart.name));
        },
        "",
        process.env.MADARCH_TEST_PG_URL,
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

async function createEntity(
  url: string,
  operation: TypedOperation<GraphRow, z.infer<typeof createdEntity>>,
  input: GraphRow,
): Promise<string> {
  const receipt = await call(url, operation, input);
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
    assert.ok(!(await names(url)).includes(serviceCreate.name));
    const detail = await call(url, componentGet, { id: state.componentId });
    assert.equal(detail.entity.id, state.componentId);
    await createEntity(url, componentCreate, component("Second component", state.ownerId));
  };
  try {
    await serve(async (url) => {
      await call(url, start.create, { name: workspace, template: "product-management" });
      assert.ok((await names(url)).includes(serviceCreate.name), "The template must enable service.create");
      state.ownerId = await createEntity(url, serviceCreate, { requestId: "owner", name: "Core" });
      const causeId = await createEntity(url, requirementCreate, {
        requestId: "task-cause",
        identifier: "FR-TASK-CAUSE",
        statement: "Task fixture requirement",
      });
      const wrongKind = await createEntity(url, taskCreate, { causeId, requestId: "task", title: "Not a service" });
      await expectInvalid(url, componentCreate, component("Wrong kind", wrongKind));
      state.componentId = await createEntity(url, componentCreate, component("First component", state.ownerId));
      await call(url, start.create, { name: `${workspace}-other`, template: "product-management" });
      await expectInvalid(url, componentCreate, component("Foreign owner", state.ownerId));
      await call(url, start.open, { workspaceId: workspace });
      await call(url, start.plugins, { disable: ["service"] });
      if (!pgUrl) await verify(url);
    });
    if (pgUrl) await serve(verify);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
