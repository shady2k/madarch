import { z } from "zod";
import { graphRow } from "../packages/contracts/graph/src/index.ts";
import { graphOperation } from "../packages/contracts/graph/src/operations.ts";
import { defineEntityTestOperation, entityTestOperations } from "../test-support/entity-test-operations.ts";
import assert from "node:assert/strict";
import { serveTest } from "./cli-timeout.ts";

import { callApp, withAppServer, type AppCommand } from "../test-support/app-server.ts";

const documentList = entityTestOperations("document").list;
const trackerSeed = defineEntityTestOperation("tracker.seed", graphRow);

const GRAPH_READS = [
  "graph.schema",
  "graph.search",
  "graph.show",
  "graph.neighbors",
  "graph.batch_get",
  "graph.text",
  "events.list",
  "events.catalog",
];

const TRACKER_READS = ["product.read", "milestone.read", "task.read", "defect.read", "person.read", "tracker.read"];
const TRACKER_ACCESS = JSON.stringify({
  principal: { id: "alice" },
  workspaceId: "madarch-tracker",
  revision: "1",
  permissions: TRACKER_READS,
});

const PM_ENTITIES = [
  "task",
  "requirement",
  "use-case",
  "milestone",
  "adr",
  "diagram",
  "component",
  "glossary-term",
  "person",
  "environment",
  "deployment",
  "host",
  "software-system",
  "crosscutting-concept",
  "domain",
  "bounded-context",
  "contract",
  "api-operation",
] as const;

const PM_ACCESS = JSON.stringify({
  principal: { id: "alice" },
  workspaceId: "pm-clean-space",
  revision: "1",
  permissions: [...PM_ENTITIES.flatMap((p) => [`${p}.read`, `${p}.write`]), "template.read", "template.write"],
});

function runApp(args: AppCommand, extra: Record<string, string>) {
  const access = JSON.parse(extra.MADARCH_HOST_ACCESS === "{invalid" ? "{}" : (extra.MADARCH_HOST_ACCESS ?? "{}")) as {
    workspaceId?: string;
  };
  const isTracker = extra.MADARCH_TEMPLATE === "tracker" || extra.MADARCH_SEED === "tracker";
  const plugins = isTracker
    ? ["graph", "product", "milestone", "task", "defect", "person", "tracker"]
    : ["graph", "product-management", ...PM_ENTITIES];
  const workspace = access.workspaceId ? { id: access.workspaceId, plugins } : undefined;
  return withAppServer(
    { MADARCH_HOST_ACCESS: "{invalid", ...extra },
    ({ origin }) => callApp(origin, args),
    workspace ? { workspace } : {},
  );
}

serveTest("app memory graph mode keeps default empty start and fails closed without host grants", async () => {
  assert.deepEqual(await runApp(["list"], {}), { status: 0, output: { operations: [] } });
  assert.deepEqual(await runApp(["list"], { MADARCH_GRAPH: "memory" }), { status: 0, output: { operations: [] } });
  assert.deepEqual(await runApp(["describe", "graph.read"], { MADARCH_GRAPH: "memory" }), {
    status: 1,
    output: { error: "Operation not found" },
  });
  assert.deepEqual(await runApp(["list"], { MADARCH_GRAPH: "memory", MADARCH_HOST_ACCESS: "{invalid" }), {
    status: 0,
    output: { operations: [] },
  });
});

serveTest("app memory graph mode enforces per-permission visibility on graph and entity operations", async () => {
  assert.deepEqual(await runApp(["describe", "task.list"], { MADARCH_GRAPH: "memory" }), {
    status: 1,
    output: { error: "Operation not found" },
  });
  const readOnly = JSON.stringify({
    principal: { id: "alice" },
    workspaceId: "g1",
    revision: "1",
    permissions: ["graph.read"],
  });
  assert.deepEqual(await runApp(["list"], { MADARCH_GRAPH: "memory", MADARCH_HOST_ACCESS: readOnly }), {
    status: 0,
    output: { operations: ["graph.read", "graph.counts", "graph.nodes", ...GRAPH_READS].sort() },
  });
  assert.deepEqual(
    await runApp(["describe", "graph.apply"], { MADARCH_GRAPH: "memory", MADARCH_HOST_ACCESS: readOnly }),
    {
      status: 1,
      output: { error: "Operation not found" },
    },
  );
});

serveTest("app memory graph mode runs list, describe, and invoke with explicit host grants", async () => {
  const full = JSON.stringify({
    principal: { id: "alice" },
    workspaceId: "g1",
    revision: "1",
    permissions: ["graph.read", "graph.apply"],
  });
  const env = { MADARCH_GRAPH: "memory", MADARCH_HOST_ACCESS: full };
  assert.deepEqual(await runApp(["list", "--limit", "100"], env), {
    status: 0,
    output: { operations: ["graph.read", "graph.counts", "graph.nodes", "graph.apply", ...GRAPH_READS].sort() },
  });
  const described = await runApp(["describe", "graph.read"], env);
  assert.equal(described.status, 0);
  assert.equal((described.output as { name: string }).name, "graph.read");
  assert.deepEqual(await runApp(["invoke", "graph.read", "{}"], env), { status: 0, output: { items: [] } });
  const payload = JSON.stringify({
    requestId: "r1",
    changes: [{ kind: "support", value: { id: "j1", fact: "f1", validFrom: "2026-01-01T00:00:00Z" } }],
  });
  assert.deepEqual(await runApp(["invoke", "graph.apply", payload], env), {
    status: 0,
    output: { outcome: "committed" },
  });
});

serveTest(
  "app memory graph mode defaults to clean product-management template with the permitted entities and 0 demo records",
  async () => {
    const env = { MADARCH_GRAPH: "memory", MADARCH_HOST_ACCESS: PM_ACCESS };
    const listed = await runApp(["list", "--limit", "100"], env);
    assert.equal(listed.status, 0);
    const { operations: ops } = listed.output as { operations: string[] };
    const expected = [
      ...PM_ENTITIES.map((kind) => `${kind}.list`),
      "template.describe",
      "template.state",
      "template.apply",
      "template.configure",
    ];
    for (const name of expected) assert.ok(ops.includes(name), `expected ${name}`);
    assert.ok(!ops.includes(documentList.name), "document.list must not be active in product-management template");
    assert.ok(!ops.includes(trackerSeed.name), "tracker.seed must not be active in product-management template");
    for (const op of ["task.list", "requirement.list", "component.list"]) {
      const res = await runApp(["invoke", op, "{}"], env);
      assert.equal(res.status, 0);
      assert.deepEqual(z.object({ items: graphRow.array() }).parse(res.output).items, []);
    }
  },
);

serveTest("app memory graph mode supports explicit tracker template and MADARCH_SEED=tracker", async () => {
  const env = {
    MADARCH_GRAPH: "memory",
    MADARCH_TEMPLATE: "tracker",
    MADARCH_SEED: "tracker",
    MADARCH_HOST_ACCESS: TRACKER_ACCESS,
  };
  const listed = await runApp(["list", "--limit", "100"], env);
  assert.equal(listed.status, 0);
  const { operations: ops } = listed.output as { operations: string[] };
  for (const name of ["product.list", "milestone.list", "task.list", "defect.list", "person.list", "tracker.preset"]) {
    assert.ok(ops.includes(name), `expected ${name} in operations list`);
  }
  assert.ok(!ops.includes(trackerSeed.name), "tracker.seed must require tracker.write");
  assert.equal((await runApp(["invoke", "tracker.seed", '{"requestId":"denied"}'], env)).status, 1);
  const tasks = await runApp(["invoke", "task.list", "{}"], env);
  assert.equal(tasks.status, 0);
  assert.ok((tasks.output as { items: Array<{ id: string }> }).items.some((item) => item.id === "tsk-wire-tracker"));
  const products = await runApp(["invoke", "product.list", "{}"], env);
  assert.equal(products.status, 0);
  assert.ok((products.output as { items: Array<{ name?: string }> }).items.some((item) => item.name === "madarch"));
});

serveTest("graph.counts returns counts only for readable and enabled collections", async () => {
  const access = (permissions: string[]) =>
    JSON.stringify({
      principal: { id: "alice" },
      workspaceId: "madarch-tracker",
      revision: "1",
      permissions,
    });
  const env = { MADARCH_GRAPH: "memory", MADARCH_SEED: "tracker", MADARCH_TEMPLATE: "tracker" };
  const collections = ["task.list", "defect.list", "requirement.list", "unknown.list", "task.list"];
  const run = (perms: string[]) =>
    runApp(["invoke", "graph.counts", JSON.stringify({ collections })], {
      ...env,
      MADARCH_HOST_ACCESS: access(perms),
    });
  assert.deepEqual(await run(["graph.read", "task.read", "requirement.read"]), {
    status: 0,
    output: { "task.list": 2 },
  });
  assert.deepEqual(await run(["graph.read"]), { status: 0, output: {} });
  assert.equal((await run(["task.read"])).status, 1);
});

serveTest("graph.counts publishes an executable CLI example", async () => {
  const env = {
    MADARCH_GRAPH: "memory",
    MADARCH_HOST_ACCESS: JSON.stringify({
      principal: { id: "alice" },
      workspaceId: "counts-example",
      revision: "1",
      permissions: ["graph.read", "task.read"],
    }),
  };
  const listed = await runApp(["list", "--limit", "100"], env);
  assert.equal(listed.status, 0);
  assert.ok((listed.output as string[]).includes(graphOperation.counts.name));
  const described = await runApp(["describe", "graph.counts"], env);
  assert.equal(described.status, 0);
  const { inputDescription, inputExample } = z
    .object({ inputDescription: z.string(), inputExample: z.object({ collections: z.string().array() }) })
    .parse(described.output);
  assert.match(inputDescription, /collections/);
  assert.deepEqual(inputExample, { collections: ["task.list"] });
  assert.deepEqual(await runApp(["invoke", "graph.counts", JSON.stringify(inputExample)], env), {
    status: 0,
    output: { "task.list": 0 },
  });
});
