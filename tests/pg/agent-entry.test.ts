import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { withApp, bin } from "./app-server.ts";
import { withMcpProcess } from "../mcp.test.ts";

const AT = "2026-01-01T00:00:00.000Z";
const SHA = "d8bcbd48bfee58ef40271a9bbe1e852e9ac85e7f";
const PATH = "plugins/entity/task/src/ops.ts";
const code = readFileSync(PATH, "utf8");
const createLine = code.split("\n").findIndex((line) => line.includes('"task.create"')) + 1;
const evidence = { source: PATH, commitSha: SHA, verifiedAt: AT };

function facts(deployed: boolean) {
  const nodes = [
    { id: "scenario", entityType: "use-case", title: "Создание задачи" },
    { id: "requirement", entityType: "requirement", title: "Create a task in the active workspace" },
    { id: "adr", entityType: "adr", title: "Task writes use operations" },
    { id: "owner", entityType: "person", title: "Alexander" },
    { id: "component", entityType: "component", title: "Task" },
    { id: "file", entityType: "file", title: PATH, key: PATH, evidence },
    {
      id: "symbol",
      key: "task.create symbol",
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
  const secret = crypto.randomUUID();
  return withApp(
    async ({ origin, env, post }) => {
      assert.equal(
        (await post("workspace.create", { name: crypto.randomUUID(), template: "dev-workspace" })).status,
        200,
      );
      const changes = facts(deployed).map((fact) => ({
        kind: "support",
        value: { id: `${fact.kind}:${fact.value.id}`, fact, validFrom: AT },
      }));
      assert.equal((await post("graph.apply", { requestId: "fixture", changes })).status, 200);
      const pair = (route: string, body: object, browser = false) =>
        fetch(`${origin}/api/pairing/${route}`, {
          method: "POST",
          body: JSON.stringify(body),
          headers: {
            "content-type": "application/json",
            ...(browser ? { origin, authorization: `Basic ${btoa(`operator:${secret}`)}` } : {}),
          },
        });
      const pending = (await (await pair("requests", {})).json()) as { claim: string; code: string };
      assert.equal((await pair("approve", { code: pending.code }, true)).status, 200);
      const credential = (await (await pair("claim", { claim: pending.claim })).json()) as {
        token: string;
        expiresAt: string;
      };
      await Bun.write(
        `${env.XDG_CONFIG_HOME ?? ""}/madarch/cli-profiles/active.json`,
        JSON.stringify({ origin, ...credential }),
      );
      if (deployed) cliRoute((args) => runCli(args, env));
      await mcpRoute(env, deployed);
    },
    { MADARCH_PAIRING_APPROVAL: secret },
  );
}
function runCli(args: string[], env: NodeJS.ProcessEnv) {
  const r = spawnSync(bin[0] ?? "", args, { env, encoding: "utf8", timeout: 15000 });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  return r.stdout.trim();
}
type Run = (args: string[]) => string;
function cliRoute(run: Run) {
  assert.match(run(["ls"]), /use-case\s+1/);
  const schema = JSON.parse(run(["ls", "--json"])) as { relations: string[]; freshness: { commitSha: string } };
  assert.ok(schema.relations.includes("implemented-in"));
  assert.equal(schema.freshness.commitSha, SHA);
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
  assert.match(
    run(["cat", "task.create symbol", "--lines", `${String(createLine)}-${String(createLine)}`]),
    /task\.create/,
  );
  const source = JSON.parse(
    run(["cat", "task.create symbol", "--lines", `${String(createLine)}-${String(createLine)}`, "--json"]),
  ) as {
    evidence: unknown;
  };
  assert.deepEqual(source.evidence, { ...evidence, supportId: "node:symbol", validFrom: AT, revokedAt: null });
}

function mcpRequests(env: NodeJS.ProcessEnv) {
  const requests = [
    { method: "tools/list" },
    {
      method: "tools/call",
      params: {
        name: "graph.show",
        arguments: { id: "symbol", key: "task.create symbol", depth: 2, direction: "out" },
      },
    },
    {
      method: "tools/call",
      params: { name: "operations.invoke", arguments: { name: "graph.show", input: { id: "deployment" } } },
    },
    { method: "tools/call", params: { name: "graph.search", arguments: { type: "file", fields: { key: PATH } } } },
  ];
  return withMcpProcess(bin, env, async (call) => {
    const results: Record<string, unknown>[] = [];
    for (const request of requests)
      results.push((await call(request.method, request.params)) as Record<string, unknown>);
    return results;
  });
}
async function mcpRoute(env: NodeJS.ProcessEnv, deployed: boolean) {
  const results = await mcpRequests(env);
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
  async () => {
    await harness(true);
    await harness(false);
  },
);
