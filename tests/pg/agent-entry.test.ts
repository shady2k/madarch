import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { PG_URL } from "./pg-helpers.ts";

const AT = "2026-01-01T00:00:00.000Z";
const SHA = "d8bcbd48bfee58ef40271a9bbe1e852e9ac85e7f";
const PATH = "plugins/entity/task/src/ops.ts";
const code = readFileSync(PATH, "utf8");
const createLine = code.split("\n").findIndex((line) => line.includes('"task.create"')) + 1;
const evidence = { source: PATH, commitSha: SHA, verifiedAt: AT };
const codeTypes = ["service", "repository", "directory", "file", "module", "symbol", "database", "table"];

function facts(deployed: boolean) {
  const nodes = [
    { id: "scenario", entityType: "use-case", title: "Создание задачи" },
    { id: "requirement", entityType: "requirement", title: "Create a task in the active workspace" },
    { id: "adr", entityType: "adr", title: "Task writes use operations.v1" },
    { id: "owner", entityType: "person", title: "Alexander" },
    { id: "component", entityType: "component", title: "Task" },
    { id: "file", entityType: "file", title: PATH, key: PATH, evidence },
    {
      id: "symbol",
      entityType: "symbol",
      title: "task.create",
      text: code,
      evidence,
    },
    { id: "stand", entityType: "environment", title: ":7823" },
    ...(deployed ? [{ id: "deployment", entityType: "deployment", title: "Deployed to :7823", evidence }] : []),
  ];
  const links: [string, string, string][] = [
    ["scenario", "requirement", "requires"],
    ["requirement", "adr", "decided-by"],
    ["adr", "owner", "owned-by"],
    ["adr", "component", "implemented-by"],
    ["component", "file", "implemented-in"],
    ["file", "symbol", "contains"],
  ];
  if (deployed) links.push(["symbol", "deployment", "deployed-by"], ["deployment", "stand", "runs-in"]);
  return [
    ...nodes.map((value) => ({ kind: "node", value })),
    ...links.map(([fromId, toId, relationType]) => ({
      kind: "edge",
      value: { id: `${fromId}-${toId}`, fromId, toId, relationType, active: true, evidence },
    })),
  ];
}

function harness(deployed: boolean) {
  const workspaceId = crypto.randomUUID();
  const access = (permissions: string[]) =>
    JSON.stringify({ workspaceId, principal: { id: "agent" }, revision: "1", permissions });
  function run(
    args: string[],
    input?: string,
    permissions = ["graph.read", ...codeTypes.map((type) => type + ".read")],
  ) {
    const env = { ...process.env, MADARCH_PG_URL: PG_URL, MADARCH_GRAPH: "", MADARCH_HOST_ACCESS: access(permissions) };
    const result = spawnSync(process.execPath, ["apps/madarch/src/main.ts", ...args], {
      env,
      input,
      encoding: "utf8",
      timeout: 15_000,
    });
    assert.equal(result.status, 0, result.stderr || result.stdout || result.error?.message);
    return result.stdout.trim();
  }
  const changes = facts(deployed).map((fact) => ({
    kind: "support",
    value: { id: `${fact.kind}:${fact.value.id}`, fact, validFrom: AT },
  }));
  const outcome = run(["invoke", "graph.apply", JSON.stringify({ requestId: "fixture", changes })], undefined, [
    "graph.apply",
  ]);
  assert.deepEqual(JSON.parse(outcome), { outcome: "committed" });
  return run;
}

type Run = ReturnType<typeof harness>;

function cliRoute(run: Run) {
  assert.match(run(["ls"]), /use-case\s+1/);
  const schema = JSON.parse(run(["ls", "--json"])) as { relations: string[] };
  assert.ok(schema.relations.includes("implemented-in"));
  const found = JSON.parse(run(["grep", "Создание задачи", "--type", "use-case", "--json"])) as {
    items: { id: string }[];
  };
  const scenario = found.items[0]?.id;
  assert.equal(scenario, "scenario");
  const decision = JSON.parse(run(["show", scenario, "--depth", "3", "--json"])) as {
    traversal: { nodes: { id: string }[] };
  };
  assert.ok(decision.traversal.nodes.some((node) => node.id === "owner"));
  assert.ok(decision.traversal.nodes.some((node) => node.id === "component"));
  const code = JSON.parse(run(["show", "component", "--depth", "2", "--json"])) as {
    traversal: { nodes: { title: string }[] };
  };
  assert.ok(code.traversal.nodes.some((node) => node.title === PATH));
  assert.ok(code.traversal.nodes.some((node) => node.title === "task.create"));
  assert.match(run(["cat", "symbol", "--lines", `${String(createLine)}-${String(createLine)}`]), /task\.create/);
  const source = JSON.parse(
    run(["cat", "symbol", "--lines", `${String(createLine)}-${String(createLine)}`, "--json"]),
  ) as {
    evidence: unknown;
  };
  assert.deepEqual(source.evidence, { ...evidence, supportId: "node:symbol", validFrom: AT, revokedAt: null });
  const listed = JSON.parse(run(["list"])) as string[];
  for (const type of codeTypes) assert.ok(listed.includes(type + ".list"));
}

function mcpRequests(run: Run) {
  const requests = [
    { method: "tools/list" },
    { method: "tools/call", params: { name: "graph.show", arguments: { id: "symbol", depth: 2, direction: "out" } } },
    {
      method: "tools/call",
      params: { name: "operations.invoke", arguments: { name: "graph.show", input: { id: "deployment" } } },
    },
    { method: "tools/call", params: { name: "graph.search", arguments: { type: "file", fields: { key: PATH } } } },
  ];
  const input = requests.map((request, id) => JSON.stringify({ ...request, id, jsonrpc: "2.0" })).join("\n") + "\n";
  return run(["mcp"], input)
    .split("\n")
    .map((line) => (JSON.parse(line) as { result: Record<string, unknown> }).result);
}

function mcpRoute(run: Run, deployed: boolean) {
  const results = mcpRequests(run);
  const names = (results[0]?.tools as { name: string }[]).map((tool) => tool.name);
  assert.deepEqual(names, [
    "operations.list",
    "operations.describe",
    "operations.invoke",
    "graph.schema",
    "graph.search",
    "graph.show",
    "graph.text",
  ]);
  const symbol = results[1]?.structuredContent as {
    evidence: { commitSha: string };
    traversal: { nodes: { title: string }[] };
  };
  assert.equal(symbol.evidence.commitSha, SHA);
  assert.equal(
    symbol.traversal.nodes.some((node) => node.title === ":7823"),
    deployed,
  );
  const deployment = results[2]?.structuredContent as { status: string; evidence?: { verifiedAt: string } };
  assert.equal(deployment.status, deployed ? "found" : "unknown");
  assert.equal(deployment.evidence?.verifiedAt, deployed ? AT : undefined);
  const found = results[3]?.structuredContent as { items: { title: string }[]; coverage: string };
  assert.deepEqual(
    found.items.map((item) => item.title),
    [PATH],
  );
  assert.equal(found.coverage, "complete");
}

void test(
  "cold agent locates task.create, its owner and deployment through the app CLI and MCP",
  { timeout: 60_000 },
  () => {
    const run = harness(true);
    cliRoute(run);
    mcpRoute(run, true);
    mcpRoute(harness(false), false);
  },
);
