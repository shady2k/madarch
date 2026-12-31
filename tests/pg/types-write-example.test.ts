import assert from "node:assert/strict";
import { test } from "node:test";
import { withMcpProcess } from "../mcp.test.ts";
import { bin, withApp } from "./app-server.ts";
import { NO_ABORT, withStorage } from "./pg-helpers.ts";

type App = Parameters<Parameters<typeof withApp>[0]>[0];
type Adapter = "cli" | "mcp";
type Receipt = { outcome: string; written: boolean; replayed?: boolean; results?: unknown[] };
type Write = { type: string; input: Record<string, unknown>; binding?: object };
type Example = { key: string; writes: Write[] };
type Details = {
  relations: { relation: string; direction: string; targetTypes?: string[] }[];
  writeExample?: Example;
};

async function ownerPost(origin: string) {
  const login = await fetch(origin + "/api/auth/local", {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(login.status, 204);
  const cookie = login.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie);
  return (path: string, input: object, owner = true) =>
    fetch(origin + path, {
      method: "POST",
      body: JSON.stringify(input),
      headers: { "content-type": "application/json", ...(owner && { cookie, origin, "x-madarch-request": "invoke" }) },
    });
}

async function pair(
  app: App,
  post: Awaited<ReturnType<typeof ownerPost>>,
  adapter: Adapter,
  types: string[],
  actions: string[],
) {
  const route = adapter === "cli" ? "/api/pairing/requests" : "/api/pairing/mcp/requests";
  const pending = await post(route, {}, false);
  assert.equal(pending.status, 201);
  const { code, claim } = (await pending.json()) as { code: string; claim: string };
  const approve = await post("/api/pairing/approve", { code, name: "Discovery regression" });
  assert.equal(approve.status, 200, await approve.text());
  const response = await post("/api/pairing/claim", { claim }, false);
  assert.equal(response.status, 200);
  const { token, expiresAt, actorId } = (await response.json()) as {
    token: string;
    expiresAt: string;
    actorId: string;
  };
  assert.ok(token && actorId);
  // The pairing UI grants all enabled types. Narrow only this real token in the test database.
  const scoped = await withStorage("discovery_grant", 1, (db) =>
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
  const profile = adapter === "cli" ? "active.json" : "mcp.json";
  await Bun.write(
    `${app.env.XDG_CONFIG_HOME ?? ""}/madarch/cli-profiles/${profile}`,
    JSON.stringify({ origin: app.origin, token, expiresAt }),
  );
}

type Call = (command: string, input: Record<string, unknown>, flags: string[]) => Promise<unknown>;
function cli(app: App): Call {
  return async (command, _input, flags) => {
    const process = Bun.spawn([...bin, command, ...flags, "--json"], { env: app.env, stdout: "pipe" });
    const output = await new Response(process.stdout).text();
    assert.equal(await process.exited, 0, output);
    const value: unknown = JSON.parse(output);
    return value;
  };
}
function mcp(app: App, use: (call: Call) => Promise<void>) {
  return withMcpProcess(bin, app.env, (request) =>
    use(async (command, input) => {
      const result = (await request("tools/call", { name: `madarch_${command}`, arguments: input })) as {
        structuredContent?: unknown;
        isError?: boolean;
      };
      assert.ok(!result.isError, JSON.stringify(result));
      return result.structuredContent;
    }),
  );
}

async function discover(call: Call) {
  const list = (await call("types", { query: "FR" }, ["--query", "FR"])) as { types: { type: string }[] };
  const match = list.types.find(({ type }) => type === "requirement");
  assert.ok(match, "FR must find the requirement type");
  return (await call("types", { type: match.type }, [match.type])) as Details;
}

const write = (call: Call, example: Example) =>
  call("write", example, ["--key", example.key, "--writes", JSON.stringify(example.writes)]) as Promise<Receipt>;

async function assertEvidencePath(call: Call, example: Example) {
  const card = example.writes.find(({ type, input }) => type === "requirement" && input["identifier"]);
  const quote = example.writes.find(({ type }) => type === "quote")?.input["text"];
  assert.ok(card);
  assert.ok(typeof quote === "string");
  const found = (await call("search", { type: card.type }, ["--type", card.type])) as { items: { id: string }[] };
  assert.equal(found.items.length, 1, JSON.stringify(found));
  const requirement = found.items[0];
  assert.ok(requirement);
  const neighbors = async (id: string, relation: string) => {
    const result = (await call("neighbors", { id, direction: "out", relationTypes: [relation] }, [
      id,
      "--direction",
      "out",
      "--relation-types",
      relation,
    ])) as { items: { neighbor: { id: string; type: string } }[] };
    assert.equal(result.items.length, 1, JSON.stringify(result));
    return result.items[0]?.neighbor;
  };
  const statement = await neighbors(requirement.id, "has-statement");
  assert.equal(statement?.type, "statement");
  const source = await neighbors(statement.id, "grounded-in");
  assert.equal(source?.type, "quote");
  const shown = (await call("text", { id: source.id, field: "text" }, [source.id, "--field", "text"])) as {
    text: string;
  };
  assert.equal(shown.text, quote);
}

async function verify(call: Call) {
  const { relations, writeExample } = await discover(call);
  assert.ok(writeExample, "exact types must return an executable writeExample");
  assert.ok(
    relations.some(
      ({ relation, direction, targetTypes }) =>
        relation === "has-statement" &&
        direction === "out" &&
        targetTypes?.length === 1 &&
        targetTypes[0] === "statement",
    ),
  );
  const receipt = await write(call, writeExample);
  const { results, ...outcome } = receipt;
  assert.deepEqual(outcome, { outcome: "committed", written: true, replayed: false });
  assert.equal(results?.length, writeExample.writes.length);
  await assertEvidencePath(call, writeExample);
  const writes = structuredClone(writeExample.writes);
  for (const entry of writes) delete entry.binding;
  assert.match(JSON.stringify(await write(call, { key: "missing-binding", writes })), /binding_required/);
}

const participantTypes = ["doc.requirement", "doc.quote", "doc.statement"];
async function verifyHiddenMetadata(app: App, post: Awaited<ReturnType<typeof ownerPost>>) {
  const call = cli(app);
  await pair(app, post, "cli", participantTypes, ["read"]);
  const readOnly = await discover(call);
  assert.equal(Object.hasOwn(readOnly, "writeExample"), false);
  assert.ok(
    readOnly.relations.some(
      ({ relation, targetTypes }) => relation === "has-statement" && targetTypes?.includes("statement"),
    ),
  );

  await pair(app, post, "cli", ["doc.requirement"], ["read", "create"]);
  const narrow = await discover(call);
  assert.equal(Object.hasOwn(narrow, "writeExample"), false);
  assert.ok(!narrow.relations.some(({ relation }) => relation === "has-statement"));
  assert.doesNotMatch(JSON.stringify(narrow), /"software-system"/);
}

for (const adapter of ["cli", "mcp"] as const) {
  void test(
    `compiled ${adapter} discovers and writes a grounded requirement with a narrow grant`,
    { timeout: 60_000 },
    () =>
      withApp(async (app) => {
        const post = await ownerPost(app.origin);
        const workspace = await post("/api/operations/invoke?name=workspace.create", {
          name: crypto.randomUUID(),
          template: "product-management",
        });
        assert.equal(workspace.status, 200);
        await pair(app, post, adapter, participantTypes, ["read", "create"]);
        if (adapter === "cli") {
          await verify(cli(app));
          await verifyHiddenMetadata(app, post);
        } else await mcp(app, verify);
      }),
  );
}
