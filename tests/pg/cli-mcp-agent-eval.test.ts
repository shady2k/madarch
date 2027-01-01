import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import type { GroundedWriteInput } from "../../packages/contracts/graph/src/operations.ts";
import { results } from "../../packages/contracts/graph/src/operation-results.ts";
import { withMcpProcess } from "../mcp.test.ts";
import { bin, withApp } from "./app-server.ts";
import { NO_ABORT, withStorage } from "./pg-helpers.ts";

const SEVEN_COMMANDS = ["types", "search", "show", "text", "neighbors", "impact", "write"] as const;
const PARTICIPANT_TYPES = ["doc.requirement", "doc.quote", "doc.statement"];
const MCP_HEADERS = { accept: "application/json, text/event-stream", "content-type": "application/json" };

type App = Parameters<Parameters<typeof withApp>[0]>[0];
type Adapter = "cli" | "mcp";
type PairedToken = { token: string; actorId: string; expiresAt: string };
type Post = (path: string, input: object, owner?: boolean) => Promise<Response>;
type WriteEntry = { type: string; action: string; input: Record<string, unknown>; label?: string; binding?: object };
type WriteExample = { key: string; writes: WriteEntry[] };
type TypeDetail = {
  type: string;
  schema: Record<string, unknown>;
  prerequisites: unknown[];
  relations: Array<{ relation: string; direction: string; targetTypes?: string[] }>;
  examples: { cli: string; mcp: { name: string; arguments: { type: string } } };
  writeExample?: WriteExample;
};
type ImpactStep = { from: string; relation: string; to: string; reversed: boolean };
type ImpactResult = { revision: string; items: Array<{ id: string; type: string; depth: number; path: ImpactStep[] }> };
type CliResult = { exitCode: number; stdout: string; stderr: string; json?: unknown };
type AgentCall = (command: string, input: Record<string, unknown>, flags: string[]) => Promise<unknown>;

async function ownerPost(origin: string): Promise<Post> {
  const login = await fetch(`${origin}/api/auth/local`, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(login.status, 204);
  const cookie = login.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie);
  return (path, input, owner = true) =>
    fetch(origin + path, {
      method: "POST",
      body: JSON.stringify(input),
      headers: { "content-type": "application/json", ...(owner && { cookie, origin, "x-madarch-request": "invoke" }) },
    });
}

async function updateTokenScope(actorId: string, types: string[], actions: string[]) {
  const scoped = await withStorage("eval_scope", 1, (db) =>
    db.transaction(NO_ABORT(), (tx) =>
      tx.query("UPDATE auth_delegated_tokens SET types = $1, actions = $2 WHERE agent_id = $3 RETURNING id", [
        types,
        actions,
        actorId,
      ]),
    ),
  );
  assert.equal(scoped.outcome, "committed");
  assert.equal(scoped.value.rows.length, 1);
}

async function revokeToken(actorId: string) {
  const revoked = await withStorage("eval_revoke", 1, (db) =>
    db.transaction(NO_ABORT(), (tx) =>
      tx.query(
        "UPDATE auth_delegated_tokens SET revoked_at = clock_timestamp() WHERE agent_id = $1 AND revoked_at IS NULL RETURNING id",
        [actorId],
      ),
    ),
  );
  assert.equal(revoked.outcome, "committed");
  assert.equal(revoked.value.rows.length, 1);
}

async function pairClient(
  app: App,
  post: Post,
  adapter: Adapter,
  types: string[] | undefined,
  actions: string[],
): Promise<PairedToken> {
  const pending = await post(adapter === "cli" ? "/api/pairing/requests" : "/api/pairing/mcp/requests", {}, false);
  assert.equal(pending.status, 201);
  const { code, claim } = (await pending.json()) as { code: string; claim: string };
  assert.equal((await post("/api/pairing/approve", { code, name: `Eval ${adapter}` })).status, 200);
  const claimed = await post("/api/pairing/claim", { claim }, false);
  assert.equal(claimed.status, 200);
  const result = (await claimed.json()) as PairedToken;
  assert.ok(result.token && result.actorId);
  if (types) await updateTokenScope(result.actorId, types, actions);
  const profile = adapter === "cli" ? "active.json" : "mcp.json";
  await Bun.write(
    `${app.env.XDG_CONFIG_HOME ?? ""}/madarch/cli-profiles/${profile}`,
    JSON.stringify({ origin: app.origin, token: result.token, expiresAt: result.expiresAt }),
  );
  return result;
}

async function execCli(app: App, args: readonly string[], input?: string): Promise<CliResult> {
  const proc = Bun.spawn([...bin, ...args], {
    env: app.env,
    stdout: "pipe",
    stderr: "pipe",
    ...(input !== undefined && { stdin: new Blob([input]) }),
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  const trimmed = stdout.trim();
  const json: unknown = trimmed.startsWith("{") || trimmed.startsWith("[") ? JSON.parse(trimmed) : undefined;
  return { exitCode, stdout: trimmed, stderr: stderr.trim(), json };
}

function makeCliCaller(app: App, counter: { count: number }): AgentCall {
  return async (command, _input, flags) => {
    counter.count += 1;
    const res = await execCli(app, [command, ...flags, "--json"]);
    assert.equal(res.exitCode, 0, res.stdout || res.stderr);
    return res.json;
  };
}

function withMcpCaller(app: App, counter: { count: number }, use: (call: AgentCall) => Promise<void>) {
  return withMcpProcess(bin, app.env, (request) =>
    use(async (command, input) => {
      counter.count += 1;
      const result = (await request("tools/call", { name: `madarch_${command}`, arguments: input })) as {
        structuredContent?: unknown;
        isError?: boolean;
      };
      assert.ok(!result.isError, JSON.stringify(result));
      return result.structuredContent;
    }),
  );
}

function parseCliExample(example: string): string[] {
  assert.ok(example.startsWith("madarch "), `Expected CLI example to start with 'madarch ': ${example}`);
  return example.slice("madarch ".length).trim().split(/\s+/);
}

async function setupWorkspace(app: App): Promise<Post> {
  const post = await ownerPost(app.origin);
  const ws = await post("/api/operations/invoke?name=workspace.create", {
    name: crypto.randomUUID(),
    template: "product-management",
  });
  assert.equal(ws.status, 200);
  return post;
}

async function mcpHttpPost(origin: string, token: string, method: string) {
  const res = await fetch(`${origin}/mcp`, {
    method: "POST",
    headers: { ...MCP_HEADERS, authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method }),
  });
  const body = (await res.json().catch(() => ({}))) as { result?: { tools?: { name: string }[] } };
  return { status: res.status, body };
}

async function assertEvidenceChain(call: AgentCall, example: WriteExample) {
  const card = example.writes.find((entry) => entry.type === "requirement");
  const expectedQuote = example.writes.find((entry) => entry.type === "quote")?.input["text"];
  assert.ok(card && typeof expectedQuote === "string");
  const found = (await call("search", { type: card.type }, ["--type", card.type])) as { items: { id: string }[] };
  assert.equal(found.items.length, 1);
  const requirement = found.items[0];
  assert.ok(requirement);
  const shown = (await call("show", { id: requirement.id }, [requirement.id])) as { status: string };
  assert.equal(shown.status, "found");
  const frNeighbors = (await call(
    "neighbors",
    { id: requirement.id, direction: "out", relationTypes: ["has-statement"] },
    [requirement.id, "--direction", "out", "--relation-types", "has-statement"],
  )) as { items: { neighbor: { id: string; type: string } }[] };
  const statement = frNeighbors.items[0]?.neighbor;
  assert.equal(statement?.type, "statement");
  const stmtNeighbors = (await call(
    "neighbors",
    { id: statement.id, direction: "out", relationTypes: ["grounded-in"] },
    [statement.id, "--direction", "out", "--relation-types", "grounded-in"],
  )) as { items: { neighbor: { id: string; type: string } }[] };
  const quote = stmtNeighbors.items[0]?.neighbor;
  assert.equal(quote?.type, "quote");
  const text = (await call("text", { id: quote.id, field: "text" }, [quote.id, "--field", "text"])) as { text: string };
  assert.equal(text.text, expectedQuote);
}

async function runCleanAgentThreeCallEval(call: AgentCall, counter: { count: number }) {
  counter.count = 0;
  const list = (await call("types", { query: "FR" }, ["--query", "FR"])) as { types: { type: string }[] };
  const match = list.types.find(({ type }) => type === "requirement");
  assert.ok(match, "types --query FR must discover requirement");
  const detail = (await call("types", { type: match.type }, [match.type])) as TypeDetail;
  assert.ok(detail.writeExample, "exact types must expose executable writeExample without source knowledge");
  assert.ok(
    detail.relations.some(
      ({ relation, direction, targetTypes }) =>
        relation === "has-statement" && direction === "out" && targetTypes?.includes("statement"),
    ),
  );
  const receipt = (await call("write", detail.writeExample, [
    "--key",
    detail.writeExample.key,
    "--writes",
    JSON.stringify(detail.writeExample.writes),
  ])) as { outcome: string; written: boolean };
  assert.equal(receipt.outcome, "committed");
  assert.equal(receipt.written, true);
  assert.ok(counter.count <= 3, `Expected <= 3 calls for clean-agent write, got ${String(counter.count)}`);
  await assertEvidenceChain(call, detail.writeExample);
}

void test("eval(pg): compiled CLI and paired MCP expose all 7 symmetric commands", { timeout: 60_000 }, () =>
  withApp(async (app) => {
    const post = await setupWorkspace(app);
    await pairClient(app, post, "cli", PARTICIPANT_TYPES, ["read", "create"]);
    await pairClient(app, post, "mcp", PARTICIPANT_TYPES, ["read", "create"]);
    const help = await execCli(app, ["--help"]);
    assert.equal(help.exitCode, 0);
    for (const name of SEVEN_COMMANDS) assert.match(help.stdout, new RegExp(`\\b${name}\\b`));
    await withMcpProcess(bin, app.env, async (request) => {
      const listed = (await request("tools/list", {})) as { tools: { name: string }[] };
      assert.deepEqual(
        listed.tools.map((tool) => tool.name),
        SEVEN_COMMANDS.map((name) => `madarch_${name}`),
      );
    });
  }),
);

for (const adapter of ["cli", "mcp"] as const) {
  void test(
    `eval(pg): clean ${adapter} agent creates grounded FR in <= 3 calls from types alone and reads chain under same grant`,
    { timeout: 60_000 },
    () =>
      withApp(async (app) => {
        const post = await setupWorkspace(app);
        await pairClient(app, post, adapter, PARTICIPANT_TYPES, ["read", "create"]);
        const counter = { count: 0 };
        if (adapter === "cli") await runCleanAgentThreeCallEval(makeCliCaller(app, counter), counter);
        else await withMcpCaller(app, counter, (call) => runCleanAgentThreeCallEval(call, counter));
      }),
  );
}

const groundedRequirement = {
  type: "requirement",
  input: { statement: "Show the saved receipt.", status: "draft" },
  grounding: { kind: "quote", text: "I need a receipt.", author: "Reporter", context: "Interview" },
} satisfies GroundedWriteInput["create"];

async function writeStdin(app: App, input: GroundedWriteInput) {
  const result = await execCli(app, ["write", "--stdin", "--json"], JSON.stringify(input));
  assert.equal(result.exitCode, 0, result.stdout || result.stderr);
  return results.write.parse(result.json);
}

async function checkReuse(call: AgentCall, entityId: string, quoteId: string) {
  const found = results.show.parse(await call("show", { id: "FR-001", include: ["fields"] }, []));
  assert.equal(found.status, "found");
  assert.equal(found.id, entityId);
  assert.equal(found.fields?.identifier, "FR-001");
  const reused = results.write.parse(
    await call(
      "write",
      {
        key: "declarative-existing-quote",
        create: {
          ...groundedRequirement,
          input: { ...groundedRequirement.input, identifier: "FR-007", statement: "Retain the saved receipt." },
          grounding: { kind: "quote-ref", id: quoteId },
        },
      },
      [],
    ),
  );
  assert.equal(reused.outcome, "committed", JSON.stringify(reused));
  const card = reused.results?.find(({ ref }) => ref === "entity");
  const proof = reused.results?.find(({ ref }) => ref === "statement");
  assert.ok(card && proof);
  await assertGroundedChain(call, card.id, proof.id, quoteId);
  const second = results.show.parse(await call("show", { id: "FR-007" }, []));
  assert.equal(second.status, "found");
  assert.equal(second.id, card.id);
  for (const [type, count] of [
    ["quote", 1],
    ["statement", 2],
  ] as const) {
    const foundType = results.search.parse(await call("search", { type }, []));
    assert.equal(foundType.items.length, count);
  }
}

async function assertGroundedChain(call: AgentCall, entity: string, proof: string, source: string) {
  for (const [id, relation, to] of [
    [entity, "has-statement", proof],
    [proof, "grounded-in", source],
  ] as const) {
    const links = results.neighbors.parse(
      await call("neighbors", { id, direction: "out", relationTypes: [relation] }, []),
    );
    assert.deepEqual(
      links.items.map(({ toId }) => toId),
      [to],
    );
  }
}

async function checkQuoteWrite(app: App) {
  const post = await setupWorkspace(app);
  for (const adapter of ["cli", "mcp"] as const)
    await pairClient(app, post, adapter, PARTICIPANT_TYPES, ["read", "create"]);
  const input = { key: "declarative-quote", create: groundedRequirement };
  assert.deepEqual(await writeStdin(app, { ...input, dryRun: true }), {
    outcome: "rolled_back",
    written: false,
    dryRun: true,
    valid: true,
  });
  const failedSource = await writeStdin(app, {
    key: "declarative-missing-quote",
    create: { ...groundedRequirement, grounding: { kind: "quote-ref", id: "missing-quote" } },
  });
  assert.equal(failedSource.outcome, "rolled_back");
  const first = await writeStdin(app, input);
  assert.equal(first.outcome, "committed", JSON.stringify(first));
  const quote = first.results?.find(({ ref }) => ref === "quote");
  const entity = first.results?.find(({ ref }) => ref === "entity");
  assert.ok(quote && entity);
  assert.deepEqual(await writeStdin(app, input), { ...first, written: false, replayed: true });
  await withMcpCaller(app, { count: 0 }, (call) => checkReuse(call, entity.id, quote.id));
}

void test("pg: compiled CLI stdin and MCP share atomic grounded creation", { timeout: 60_000 }, () =>
  withApp(checkQuoteWrite),
);

async function seedGroundingSource(post: Post, type: "file" | "document") {
  const content = "Show a receipt after saving.";
  const digest = createHash("sha256").update(content).digest("hex");
  const evidence = { source: "repo", path: "README.md", commitSha: "a".repeat(40), lineStart: 1, lineEnd: 1, digest };
  const id = `declarative-source-${type}`;
  const applied = await post("/api/operations/invoke?name=graph.apply", {
    requestId: id,
    changes: [
      {
        kind: "support",
        value: {
          id: `node:${id}`,
          fact: {
            kind: "node",
            value: {
              id,
              entityType: type,
              title: "Source",
              content,
              ...(type === "file" ? { fillMode: "deterministic" } : { status: "draft" }),
              evidence,
            },
          },
          validFrom: "2026-01-01T00:00:00Z",
        },
      },
    ],
  });
  assert.equal(applied.status, 200);
  assert.deepEqual(await applied.json(), { value: { outcome: "committed" } });
  return { kind: "citation", id, ...evidence } as const;
}

async function checkCitation(call: AgentCall, grounding: Awaited<ReturnType<typeof seedGroundingSource>>) {
  const create = { ...groundedRequirement, grounding };
  const key = grounding.id;
  const bad = await call(
    "write",
    { key, create: { ...create, grounding: { ...grounding, digest: "0".repeat(64) } } },
    [],
  );
  assert.equal(results.write.parse(bad).outcome, "rolled_back");
  const receipt = results.write.parse(await call("write", { key, create }, []));
  assert.equal(receipt.outcome, "committed", `${key}: ${JSON.stringify(receipt)}`);
  const entity = receipt.results?.find(({ ref }) => ref === "entity");
  const proof = receipt.results?.find(({ ref }) => ref === "statement");
  assert.ok(entity && proof);
  assert.equal(receipt.results?.length, 4);
  await assertGroundedChain(call, entity.id, proof.id, grounding.id);
}

void test("pg: grounded creation verifies file and document excerpts", { timeout: 60_000 }, () =>
  withApp(async (app) => {
    const post = await setupWorkspace(app);
    const plugins = await post("/api/operations/invoke?name=workspace.update-plugins", { enable: ["document"] });
    assert.equal(plugins.status, 200);
    const sources = await Promise.all([seedGroundingSource(post, "file"), seedGroundingSource(post, "document")]);
    await pairClient(app, post, "mcp", [...PARTICIPANT_TYPES, "code.file", "doc.document"], ["read", "create"]);
    await withMcpCaller(app, { count: 0 }, async (call) => {
      for (const source of sources) await checkCitation(call, source);
    });
  }),
);

const IMPACT_EVIDENCE = {
  path: "tests/pg/cli-mcp-agent-eval.test.ts",
  source: "tests/pg/cli-mcp-agent-eval.test.ts",
  commitSha: "d8bcbd48bfee58ef40271a9bbe1e852e9ac85e7f",
  verifiedAt: "2026-01-01T00:00:00.000Z",
};

function contractTestGraphChanges() {
  const evidence = IMPACT_EVIDENCE;
  const nodes = [
    { id: "contract.write", entityType: "contract", title: "Write contract", evidence },
    { id: "impl.graph-ops", entityType: "requirement", title: "Graph operations", evidence },
    { id: "test.write-eval", entityType: "file", title: "Write eval test", evidence },
  ];
  const edges = [
    {
      id: "e-impl",
      fromId: "contract.write",
      toId: "impl.graph-ops",
      relationType: "implemented-by",
      active: true,
      evidence,
    },
    {
      id: "e-verify",
      fromId: "impl.graph-ops",
      toId: "test.write-eval",
      relationType: "verified-by",
      active: true,
      evidence,
    },
  ];
  return [
    ...nodes.map((value) => ({
      kind: "support",
      value: { id: `n:${value.id}`, fact: { kind: "node", value }, validFrom: "2026-01-01T00:00:00Z" },
    })),
    ...edges.map((value) => ({
      kind: "support",
      value: { id: `e:${value.id}`, fact: { kind: "edge", value }, validFrom: "2026-01-01T00:00:00Z" },
    })),
  ];
}

void test(
  "eval(pg): impact returns explaining path from contract through implementation to test on CLI and MCP",
  { timeout: 60_000 },
  () =>
    withApp(async (app) => {
      const post = await setupWorkspace(app);
      const applied = await post("/api/operations/invoke?name=graph.apply", {
        requestId: "eval-contract-impact",
        changes: contractTestGraphChanges(),
      });
      assert.equal(applied.status, 200);
      assert.deepEqual(await applied.json(), { value: { outcome: "committed" } });
      await pairClient(app, post, "cli", undefined, ["read"]);
      await pairClient(app, post, "mcp", undefined, ["read"]);
      const cliRes = await execCli(app, ["impact", "contract.write", "--to", "test.write-eval", "--json"]);
      assert.equal(cliRes.exitCode, 0, cliRes.stdout || cliRes.stderr);
      const cliImpact = cliRes.json as ImpactResult;
      const hit = cliImpact.items[0];
      assert.ok(hit && hit.id === "test.write-eval" && hit.depth === 2);
      assert.deepEqual(hit.path, [
        { from: "contract.write", relation: "implemented-by", to: "impl.graph-ops", reversed: false },
        { from: "impl.graph-ops", relation: "verified-by", to: "test.write-eval", reversed: false },
      ]);
      await withMcpCaller(app, { count: 0 }, async (call) => {
        assert.deepEqual(await call("impact", { id: "contract.write", to: "test.write-eval" }, []), cliImpact);
      });
      const shallow = await execCli(app, [
        "impact",
        "contract.write",
        "--to",
        "test.write-eval",
        "--depth",
        "1",
        "--json",
      ]);
      assert.equal(shallow.exitCode, 0);
      assert.deepEqual((shallow.json as ImpactResult).items, []);
    }),
);

void test(
  "eval(pg): copy/paste examples from types execute cleanly across compiled CLI and MCP",
  { timeout: 60_000 },
  () =>
    withApp(async (app) => {
      const post = await setupWorkspace(app);
      await pairClient(app, post, "cli", PARTICIPANT_TYPES, ["read"]);
      await pairClient(app, post, "mcp", PARTICIPANT_TYPES, ["read"]);
      const described = (await execCli(app, ["types", "requirement", "--json"])).json as TypeDetail;
      const cliReplay = await execCli(app, parseCliExample(described.examples.cli));
      assert.equal(cliReplay.exitCode, 0, cliReplay.stdout || cliReplay.stderr);
      assert.deepEqual(cliReplay.json, described);
      await withMcpProcess(bin, app.env, async (request) => {
        const res = (await request("tools/call", {
          name: described.examples.mcp.name,
          arguments: described.examples.mcp.arguments,
        })) as { structuredContent?: unknown; isError?: boolean };
        assert.ok(!res.isError);
        assert.deepEqual(res.structuredContent, described);
      });
    }),
);

void test("eval(pg): working token transitions to stale check_grant and real revoked 401", { timeout: 60_000 }, () =>
  withApp(async (app) => {
    const post = await setupWorkspace(app);
    const cliToken = await pairClient(app, post, "cli", PARTICIPANT_TYPES, ["read", "create"]);
    const mcpToken = await pairClient(app, post, "mcp", PARTICIPANT_TYPES, ["read", "create"]);
    const before = await execCli(app, ["types", "quote", "--json"]);
    assert.equal(before.exitCode, 0);
    assert.equal((before.json as TypeDetail).type, "quote");
    await withMcpCaller(app, { count: 0 }, async (call) => {
      assert.equal(((await call("types", { type: "quote" }, [])) as TypeDetail).type, "quote");
    });
    // Positive control on direct HTTP POST /mcp with the active paired token before narrowing/revocation.
    const listedBefore = await mcpHttpPost(app.origin, mcpToken.token, "tools/list");
    assert.equal(listedBefore.status, 200);
    assert.deepEqual(
      listedBefore.body.result?.tools?.map((tool) => tool.name),
      SEVEN_COMMANDS.map((name) => `madarch_${name}`),
    );
    await updateTokenScope(cliToken.actorId, ["doc.requirement"], ["read"]);
    await updateTokenScope(mcpToken.actorId, ["doc.requirement"], ["read"]);
    const expected = {
      status: "unavailable",
      hint: { code: "check_grant", commands: ["madarch connect", "madarch connect-mcp"] },
    };
    const narrowedCli = await execCli(app, ["types", "quote", "--json"]);
    assert.deepEqual(narrowedCli.json, expected);
    for (const key of ["schema", "prerequisites", "relations", "examples", "writeExample"]) {
      assert.equal(Object.hasOwn(narrowedCli.json as object, key), false);
    }
    await withMcpCaller(app, { count: 0 }, async (call) => {
      assert.deepEqual(await call("types", { type: "quote" }, []), expected);
    });
    await revokeToken(cliToken.actorId);
    await revokeToken(mcpToken.actorId);
    const revokedCli = await execCli(app, ["types", "--json"]);
    assert.notEqual(revokedCli.exitCode, 0);
    assert.match(revokedCli.stdout + revokedCli.stderr, /madarch connect/);
    // Production handleMcpRequest rejects the exact same token with HTTP 401 after revocation.
    assert.equal((await mcpHttpPost(app.origin, mcpToken.token, "tools/list")).status, 401);
  }),
);
