import { z } from "zod";
import { graphRow, graphValue, type GraphValue } from "../../packages/contracts/graph/src/index.ts";
import { graphOperation } from "../../packages/contracts/graph/src/operations.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { withApp, bin } from "./app-server.ts";
import { withMcpProcess } from "../mcp.test.ts";

const AT = "2026-01-01T00:00:00.000Z";
const SHA = "d8bcbd48bfee58ef40271a9bbe1e852e9ac85e7f";
const PATH = "plugins/entity/task/src/ops.ts";
const FANOUT = 60;
const code = readFileSync(PATH, "utf8");
const createLine = code.split("\n").findIndex((line) => line.includes('"task.create"')) + 1;
const evidence = { path: PATH, source: PATH, commitSha: SHA, verifiedAt: AT };

function facts(deployed: boolean) {
  const nodes = [
    { id: "scenario", entityType: "doc.use-case", title: "Создание задачи" },
    { id: "requirement", entityType: "doc.requirement", title: "Create a task in the active workspace" },
    { id: "adr", entityType: "doc.adr", title: "Task writes use operations" },
    { id: "adr-0009", entityType: "doc.adr", identifier: "ADR-0009", description: "Storage decision" },
    { id: "owner", entityType: "org.person", title: "Alexander" },
    { id: "component", entityType: "c4.component", title: "Task" },
    { id: "file", entityType: "code.file", title: PATH, key: PATH, evidence },
    {
      id: "symbol",
      key: "task.create symbol",
      entityType: "code.symbol",
      title: "task.create",
      text: code,
      evidence,
    },
    { id: "stand", entityType: "ops.environment", title: ":7823" },
    ...(deployed ? [{ id: "deployment", entityType: "ops.deployment", title: "Deployed to :7823", evidence }] : []),
  ];
  const links: [string, string, string][] = [
    ["scenario", "requirement", "requires"],
    ["requirement", "adr", "decided-by"],
    ["adr", "owner", "maintained-by"],
    ["adr", "component", "implemented-by"],
    ["component", "file", "implemented-in"],
    ["file", "symbol", "includes-symbol"],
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

function request(origin: string, path: string, body: object, headers?: Record<string, string>) {
  return fetch(origin + path, {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json", ...headers },
  });
}

async function ownerSession(origin: string, secret: string) {
  const session = await request(origin, "/api/auth/local", { secret }, { origin });
  assert.equal(session.status, 204);
  const cookie = session.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie);
  return { origin, cookie };
}

async function pairClient(
  origin: string,
  owner: Record<string, string>,
  env: NodeJS.ProcessEnv,
  adapter: "cli" | "mcp",
) {
  const route = adapter === "cli" ? "requests" : "mcp/requests";
  const pending = await request(origin, `/api/pairing/${route}`, {});
  assert.equal(pending.status, 201);
  const { claim, code } = (await pending.json()) as { claim: string; code: string };
  assert.equal((await request(origin, "/api/pairing/approve", { code, name: `Test ${adapter}` }, owner)).status, 200);
  const response = await request(origin, "/api/pairing/claim", { claim });
  assert.equal(response.status, 200);
  const credential = (await response.json()) as { token: string; expiresAt: string };
  const profile = adapter === "cli" ? "active.json" : "mcp.json";
  await Bun.write(
    `${env.XDG_CONFIG_HOME ?? ""}/madarch/cli-profiles/${profile}`,
    JSON.stringify({ origin, ...credential }),
  );
}

function harness(deployed: boolean) {
  const secret = crypto.randomUUID();
  return withApp(
    async ({ origin, env }) => {
      const owner = await ownerSession(origin, secret);
      const post = (name: string, body: object) =>
        request(origin, `/api/operations/invoke?name=${encodeURIComponent(name)}`, body, {
          ...owner,
          "x-madarch-request": "invoke",
        });
      assert.equal(
        (await post("workspace.create", { name: crypto.randomUUID(), template: "product-management" })).status,
        200,
      );
      const changes = facts(deployed).map((fact) => ({
        kind: "support",
        value: {
          id: fact.value.id === "adr-0009" ? "sup-adr-9" : `${fact.kind}:${fact.value.id}`,
          fact,
          validFrom: AT,
        },
      }));
      const applied = await post("graph.apply", { requestId: "fixture", changes });
      assert.equal(applied.status, 200);
      assert.deepEqual(await applied.json(), { value: { outcome: "committed" } });
      if (deployed) {
        await pairClient(origin, owner, env, "cli");
        const run = (args: string[]) => runCli(args, env);
        cliRoute(run);
        await compactCliRoute(post, run);
        navigationCliRoute(run);
      }
      await pairClient(origin, owner, env, "mcp");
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
function parseJson(raw: string): unknown {
  const env = JSON.parse(raw) as { ok: true; data: unknown };
  assert.equal(env.ok, true, raw);
  return env.data;
}
function cliRoute(run: Run) {
  for (const id of ["adr-0009", "ADR-0009"]) {
    const page = parseJson(run(["cat", id, "--json"])) as { text?: string; evidence?: { supportId: string } };
    assert.equal(page.text, "Storage decision", JSON.stringify({ id, page }));
    assert.equal(page.evidence?.supportId, "sup-adr-9");
  }
  assert.equal(run(["ls", "--json"]), run(["types", "--json"]));
  assert.equal(run(["ls", "doc.use-case", "--json"]), run(["search", "--type", "doc.use-case", "--json"]));
  assert.equal(run(["cat", "adr-0009", "--json"]), run(["text", "adr-0009", "--json"]));
  assert.equal(
    run(["grep", "Создание задачи", "--type", "doc.use-case", "--json"]),
    run(["search", "Создание задачи", "--type", "doc.use-case", "--json"]),
  );
  const found = parseJson(run(["grep", "Создание задачи", "--type", "doc.use-case", "--json"])) as {
    items: { id: string }[];
  };
  const scenario = found.items[0]?.id;
  assert.equal(scenario, "scenario");
  const decision = parseJson(run(["show", scenario, "--depth", "3", "--json"])) as {
    traversal: { nodes: { id: string }[] };
  };
  assert.ok(decision.traversal.nodes.some((node) => node.id === "owner"));
  assert.ok(decision.traversal.nodes.some((node) => node.id === "component"));
  const code = parseJson(run(["show", "component", "--depth", "2", "--json"])) as {
    traversal: { nodes: { title: string }[] };
  };
  assert.ok(code.traversal.nodes.some((node) => node.title === PATH));
  assert.ok(code.traversal.nodes.some((node) => node.title === "task.create"));
  assert.match(
    run(["cat", "task.create symbol", "--lines", `${String(createLine)}-${String(createLine)}`]),
    /task\.create/,
  );
  const source = parseJson(
    run(["cat", "task.create symbol", "--lines", `${String(createLine)}-${String(createLine)}`, "--json"]),
  ) as { evidence: GraphValue };
  assert.deepEqual(source.evidence, { ...evidence, supportId: "node:symbol", validFrom: AT, revokedAt: null });
}

async function compactCliRoute(post: (name: string, input: object) => Promise<Response>, run: Run) {
  const changes = Array.from({ length: FANOUT }, (_, index) => {
    const id = `extra-${String(index)}`;
    return [
      { kind: "node", value: { id, entityType: "code.symbol", title: id } },
      {
        kind: "edge",
        value: {
          id: `file-${id}`,
          fromId: "file",
          toId: id,
          relationType: "includes-symbol",
          version: 1,
          fillMode: "automatic",
          active: true,
          updatedAt: AT,
          producerId: "code",
          evidence: { ...evidence, path: PATH, lineStart: index + 1 },
        },
      },
    ];
  })
    .flat()
    .map((fact) => ({
      kind: "support",
      value: { id: `${fact.kind}:${fact.value.id}`, fact, validFrom: AT },
    }));
  assert.equal((await post("graph.apply", { requestId: "fanout", changes })).status, 200);
  const raw = run(["show", "file", "--json"]);
  assert.ok(Buffer.byteLength(raw) < 12_000, `graph.show returned ${String(Buffer.byteLength(raw))} bytes`);
  const result = parseJson(raw) as { edges: GraphValue[]; edgesTotal: number; edgesHasMore: boolean };
  assert.equal(result.edges.length, 25);
  assert.equal(result.edgesTotal, FANOUT + 1);
  assert.equal(result.edgesHasMore, true);
  const output = run(["show", "file", "--limit", "2"]);
  assert.match(output, /edges 2\/61/);
  assert.match(output, /includes-symbol\s+→\s+code\.symbol/);
  assert.ok(output.includes(`${PATH}:`));
  assert.match(output, /backlinks 1\/1\nimplemented-in\s+←\s+c4\.component\s+Task/);
}

type NeighborPage = {
  items: { neighbor: { id: string }; evidence?: { path: string } }[];
  total: number;
  hasMore: boolean;
  cursor?: string;
};

function navigationCliRoute(run: Run) {
  const grep = (path: string) =>
    parseJson(run(["grep", "task.create", "--path", path, "--json"])) as { items: { id: string }[] };
  assert.deepEqual(
    grep("plugins/entity/task/").items.map(({ id }) => id),
    ["symbol"],
  );
  assert.deepEqual(grep("plugins/entity/ta").items, []);
  const walk = [
    "neighbors",
    "file",
    "--direction",
    "out",
    "--relation-types",
    "includes-symbol",
    "--node-types",
    "code.symbol",
  ];
  const first = parseJson(run([...walk, "--limit", "1", "--json"])) as NeighborPage;
  assert.equal(first.total, FANOUT + 1);
  assert.equal(first.hasMore, true);
  assert.equal(first.items[0]?.evidence, undefined);
  assert.ok(first.cursor);
  const second = parseJson(run([...walk, "--cursor", first.cursor, "--limit", "1", "--json"])) as NeighborPage;
  assert.ok(second.items[0]);
  assert.notEqual(second.items[0].neighbor.id, first.items[0]?.neighbor.id);
  const batch = parseJson(run(["batch-get", "symbol", "absent", "file", "--fields", "title", "--json"])) as {
    items: { id: string; status: string; node: GraphValue }[];
  };
  assert.deepEqual(
    batch.items.map(({ id, status }) => [id, status]),
    [
      ["symbol", "found"],
      ["absent", "unknown"],
      ["file", "found"],
    ],
  );
  assert.equal(batch.items[1]?.node, null);
}

async function navigationMcpRoute(call: Parameters<Parameters<typeof withMcpProcess>[2]>[0]) {
  const reply = z.object({ structuredContent: graphValue });
  const callTool = async (name: string, args: object) =>
    reply.parse(await call("tools/call", { name, arguments: args })).structuredContent;
  const previous = (await callTool("madarch_neighbors", {
    id: "symbol",
    direction: "in",
    relationTypes: ["includes-symbol"],
    nodeTypes: ["code.file"],
    evidence: true,
  })) as NeighborPage;
  assert.equal(previous.items[0]?.neighbor.id, "file");
  assert.equal(previous.items[0].evidence?.path, PATH);
  const impact = (await callTool("madarch_impact", {
    id: "component",
    to: "symbol",
    direction: "dependencies",
  })) as { items: { id: string; depth: number }[] };
  assert.ok(impact.items.some(({ id, depth }) => id === "symbol" && depth === 2));
  const batch = (await callTool(graphOperation.batch.name, { ids: ["absent", "symbol"], fields: ["title"] })) as {
    items: { status: string; node: { fields: object } | null }[];
  };
  assert.deepEqual(batch.items[0], { id: "absent", status: "unknown", node: null });
  assert.deepEqual(batch.items[1]?.node?.fields, { title: "task.create" });
  const search = (await callTool("madarch_search", { query: "task.create", path: "plugins/entity/task" })) as {
    items: { id: string }[];
  };
  assert.deepEqual(
    search.items.map(({ id }) => id),
    ["symbol"],
  );
}

function mcpRequests(env: NodeJS.ProcessEnv, deployed: boolean) {
  const requests: { method: string; params?: object }[] = [
    { method: "tools/list" },
    {
      method: "tools/call",
      params: {
        name: "madarch_show",
        arguments: { id: "symbol", depth: 2, direction: "out" },
      },
    },
    {
      method: "tools/call",
      params: { name: "operations.invoke", arguments: { name: "graph.show", input: { id: "deployment" } } },
    },
    {
      method: "tools/call",
      params: { name: "madarch_search", arguments: { type: "code.file", fields: { key: PATH } } },
    },
  ];
  if (deployed)
    requests.push({
      method: "tools/call",
      params: {
        name: "madarch_show",
        arguments: { id: "file", limit: 2, depth: 1, direction: "out", include: ["edges"] },
      },
    });
  return withMcpProcess(bin, env, async (call) => {
    const results = [];
    for (const request of requests) results.push(graphRow.parse(await call(request.method, request.params)));
    await navigationMcpRoute(call);
    return results;
  });
}
async function mcpRoute(env: NodeJS.ProcessEnv, deployed: boolean) {
  const results = await mcpRequests(env, deployed);
  const [listed, shown, invoked, searched, compact] = results;
  assert.ok(listed);
  assert.ok(shown);
  assert.ok(invoked);
  assert.ok(searched);
  const names = (listed.tools as { name: string }[]).map((tool) => tool.name);
  assert.deepEqual(names, [
    "madarch_types",
    "madarch_search",
    "madarch_show",
    "madarch_text",
    "madarch_neighbors",
    "madarch_impact",
    "madarch_write",
  ]);
  const symbol = shown.structuredContent as {
    evidence: { commitSha: string };
    traversal: { nodes: { title: string }[] };
  };
  assert.equal(symbol.evidence.commitSha, SHA);
  assert.equal(
    symbol.traversal.nodes.some((node) => node.title === ":7823"),
    deployed,
  );
  const deployment = invoked.structuredContent as { status: string; evidence?: { verifiedAt: string } };
  assert.equal(deployment.status, deployed ? "found" : "unknown");
  assert.equal(deployment.evidence?.verifiedAt, deployed ? AT : undefined);
  const found = searched.structuredContent as { items: { title: string }[]; coverage: string };
  assert.deepEqual(
    found.items.map((item) => item.title),
    [PATH],
  );
  assert.equal(found.coverage, "complete");
  if (deployed) checkCompactMcp(compact?.structuredContent);
}
function checkCompactMcp(output: GraphValue | undefined) {
  const file = z
    .object({
      edges: z.array(z.object({ evidence: graphValue.optional(), neighbor: z.object({ type: z.string() }) })),
      edgesTotal: z.number(),
      edgesHasMore: z.boolean(),
      traversal: z.object({
        edges: z.array(graphValue),
        nodes: z.array(graphValue),
        total: z.number(),
        hasMore: z.boolean(),
      }),
    })
    .parse(output);
  assert.equal(file.edges.length, 2);
  assert.equal(file.edgesTotal, FANOUT + 1);
  assert.equal(file.edgesHasMore, true);
  assert.ok(file.edges.every((edge) => edge.evidence === undefined && edge.neighbor.type === "code.symbol"));
  assert.equal(file.traversal.edges.length, 2);
  assert.equal(file.traversal.nodes.length, 3);
  assert.equal(file.traversal.total, FANOUT + 1);
  assert.equal(file.traversal.hasMore, true);
}

void test(
  "cold agent locates task.create, its owner and deployment through the app CLI and MCP",
  { timeout: 120_000 },
  async () => {
    await harness(true);
    await harness(false);
  },
);
