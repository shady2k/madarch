import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { CLI_PROCESS_TIMEOUT_MS, cliTest } from "./cli-timeout.ts";

const GRAPH_READS = ["graph.schema", "graph.search", "graph.show", "graph.text", "events.list"];

const DEV_ACCESS = JSON.stringify({
  principal: { id: "alice" },
  workspaceId: "madarch-dogfooding",
  revision: "1",
  permissions: [
    "task.read",
    "task.write",
    "adr.read",
    "adr.write",
    "diagram.read",
    "diagram.write",
    "component.read",
    "component.write",
    "dev.read",
  ],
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

function runApp(args: string[], extra: Record<string, string>) {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
  delete env.MADARCH_PG_URL;
  if (!("MADARCH_SEED" in extra)) delete env.MADARCH_SEED;
  if (!("MADARCH_TEMPLATE" in extra)) delete env.MADARCH_TEMPLATE;
  if (!("MADARCH_GRAPH" in extra)) delete env.MADARCH_GRAPH;
  if (!("MADARCH_HOST_ACCESS" in extra)) delete env.MADARCH_HOST_ACCESS;
  const res = spawnSync(process.execPath, ["apps/madarch/src/main.ts", ...args], {
    env,
    encoding: "utf8",
    timeout: CLI_PROCESS_TIMEOUT_MS,
  });
  return { status: res.status, output: JSON.parse(res.stdout.trim()) as unknown };
}

cliTest("app memory graph mode keeps default empty start and fails closed without host grants", () => {
  assert.deepEqual(runApp(["list"], {}), { status: 0, output: [] });
  assert.deepEqual(runApp(["list"], { MADARCH_GRAPH: "memory" }), { status: 0, output: [] });
  assert.deepEqual(runApp(["describe", "graph.read"], { MADARCH_GRAPH: "memory" }), {
    status: 1,
    output: { error: "Operation not found" },
  });
  assert.deepEqual(runApp(["list"], { MADARCH_GRAPH: "memory", MADARCH_HOST_ACCESS: "{invalid" }), {
    status: 0,
    output: [],
  });
});

cliTest("app memory graph mode enforces per-permission visibility on graph and entity operations", () => {
  assert.deepEqual(runApp(["describe", "task.list"], { MADARCH_GRAPH: "memory" }), {
    status: 1,
    output: { error: "Operation not found" },
  });
  const readOnly = JSON.stringify({
    principal: { id: "alice" },
    workspaceId: "g1",
    revision: "1",
    permissions: ["graph.read"],
  });
  assert.deepEqual(runApp(["list"], { MADARCH_GRAPH: "memory", MADARCH_HOST_ACCESS: readOnly }), {
    status: 0,
    output: ["graph.read", "graph.counts", ...GRAPH_READS],
  });
  assert.deepEqual(runApp(["describe", "graph.apply"], { MADARCH_GRAPH: "memory", MADARCH_HOST_ACCESS: readOnly }), {
    status: 1,
    output: { error: "Operation not found" },
  });
});

cliTest("app memory graph mode runs list, describe, and invoke with explicit host grants", () => {
  const full = JSON.stringify({
    principal: { id: "alice" },
    workspaceId: "g1",
    revision: "1",
    permissions: ["graph.read", "graph.apply"],
  });
  const env = { MADARCH_GRAPH: "memory", MADARCH_HOST_ACCESS: full };
  assert.deepEqual(runApp(["list"], env), {
    status: 0,
    output: ["graph.read", "graph.counts", "graph.apply", ...GRAPH_READS],
  });
  const described = runApp(["describe", "graph.read"], env);
  assert.equal(described.status, 0);
  assert.equal((described.output as { name: string }).name, "graph.read");
  assert.deepEqual(runApp(["invoke", "graph.read", "{}"], env), { status: 0, output: { items: [] } });
  const payload = JSON.stringify({
    requestId: "r1",
    changes: [{ kind: "support", value: { id: "j1", fact: "f1", validFrom: "2026-01-01T00:00:00Z" } }],
  });
  assert.deepEqual(runApp(["invoke", "graph.apply", payload], env), { status: 0, output: { outcome: "committed" } });
});

cliTest(
  "app memory graph mode defaults to clean product-management template with all 13 entities and 0 demo records",
  () => {
    const env = { MADARCH_GRAPH: "memory", MADARCH_HOST_ACCESS: PM_ACCESS };
    const listed = runApp(["list"], env);
    assert.equal(listed.status, 0);
    const ops = listed.output as string[];
    const expected = [
      "task.list",
      "requirement.list",
      "use-case.list",
      "milestone.list",
      "adr.list",
      "diagram.list",
      "component.list",
      "glossary-term.list",
      "person.list",
      "environment.list",
      "deployment.list",
      "host.list",
      "software-system.list",
      "crosscutting-concept.list",
      "domain.list",
      "bounded-context.list",
      "contract.list",
      "api-operation.list",
      "template.describe",
      "template.state",
      "template.apply",
      "template.configure",
    ];
    for (const name of expected) assert.ok(ops.includes(name), `expected ${name}`);
    assert.ok(!ops.includes("document.list"), "document.list must not be active in product-management template");
    assert.ok(!ops.includes("dev.seed"), "dev.seed must not be active in product-management template");
    for (const op of ["task.list", "requirement.list", "component.list"]) {
      const res = runApp(["invoke", op, "{}"], env);
      assert.equal(res.status, 0);
      assert.deepEqual((res.output as { items: unknown[] }).items, []);
    }
  },
);

cliTest("app memory graph mode supports explicit dev-workspace template and MADARCH_SEED=dev-workspace", () => {
  const env = {
    MADARCH_GRAPH: "memory",
    MADARCH_TEMPLATE: "dev-workspace",
    MADARCH_SEED: "dev-workspace",
    MADARCH_HOST_ACCESS: DEV_ACCESS,
  };
  const listed = runApp(["list"], env);
  assert.equal(listed.status, 0);
  const ops = listed.output as string[];
  for (const name of ["task.list", "task.create", "adr.list", "diagram.list", "component.list", "dev.preset"]) {
    assert.ok(ops.includes(name), `expected ${name} in operations list`);
  }
  assert.ok(!ops.includes("dev.seed"), "dev.seed must require dev.write");
  const tasks = runApp(["invoke", "task.list", "{}"], env);
  assert.equal(tasks.status, 0);
  assert.ok((tasks.output as { items: Array<{ id: string }> }).items.some((item) => item.id === "tsk-web-stand"));
  const adrs = runApp(["invoke", "adr.list", "{}"], env);
  assert.equal(adrs.status, 0);
  assert.ok((adrs.output as { items: Array<{ id: string }> }).items.some((item) => item.id === "adr-0001"));
});

cliTest("graph.counts returns counts only for readable and enabled collections", () => {
  const access = (permissions: string[]) =>
    JSON.stringify({
      principal: { id: "alice" },
      workspaceId: "madarch-dogfooding",
      revision: "1",
      permissions,
    });
  const env = { MADARCH_GRAPH: "memory", MADARCH_SEED: "dev-workspace", MADARCH_TEMPLATE: "dev-workspace" };
  const collections = ["task.list", "adr.list", "requirement.list", "unknown.list", "task.list"];
  const run = (perms: string[]) =>
    runApp(["invoke", "graph.counts", JSON.stringify({ collections })], {
      ...env,
      MADARCH_HOST_ACCESS: access(perms),
    });
  assert.deepEqual(run(["graph.read", "task.read", "requirement.read"]), { status: 0, output: { "task.list": 3 } });
  assert.deepEqual(run(["graph.read"]), { status: 0, output: {} });
  assert.equal(run(["task.read"]).status, 1);
});

cliTest("graph.counts publishes an executable CLI example", () => {
  const env = {
    MADARCH_GRAPH: "memory",
    MADARCH_HOST_ACCESS: JSON.stringify({
      principal: { id: "alice" },
      workspaceId: "counts-example",
      revision: "1",
      permissions: ["graph.read", "task.read"],
    }),
  };
  const listed = runApp(["list"], env);
  assert.equal(listed.status, 0);
  assert.ok((listed.output as string[]).includes("graph.counts"));
  const described = runApp(["describe", "graph.counts"], env);
  assert.equal(described.status, 0);
  const { inputDescription, inputExample } = described.output as { inputDescription: string; inputExample: unknown };
  assert.match(inputDescription, /collections/);
  assert.deepEqual(inputExample, { collections: ["task.list"] });
  assert.deepEqual(runApp(["invoke", "graph.counts", JSON.stringify(inputExample)], env), {
    status: 0,
    output: { "task.list": 0 },
  });
});
