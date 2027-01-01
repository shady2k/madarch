import { z } from "zod";
import { graphRow, graphValue, type GraphRow, type GraphValue } from "../../packages/contracts/graph/src/index.ts";
import { graphOperation } from "../../packages/contracts/graph/src/operations.ts";
import { defineOperation } from "../../packages/contracts/operations/src/index.ts";
import { defineEntityTestOperation } from "../../test-support/entity-test-operations.ts";
import { fillRun } from "../../test-support/fill-test-operations.ts";
import { startOperations } from "../../test-support/start-flow-operations.ts";
import { entityId } from "../../packages/entity-runtime/src/index.ts";
import { makeMdFixture } from "../fill-md-fixture.ts";
import { withMcpProcess } from "../mcp.test.ts";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const db = process.env.MADARCH_TEST_PG_URL;
const port = 18452;
const hostname = process.env.MADARCH_TEST_PAIRING_HOST ?? "127.0.0.1";
const origin = `http://${hostname}:${String(port)}`;
const binary = ".tmp/madarch";
const payload = {
  identifier: "UC-1",
  name: "First flight",
  goal: "Book a flight",
  participants: JSON.stringify([{ id: "traveller", label: "Traveller", targetRef: "role:traveller" }]),
  requestId: "create",
};
const parse = (raw: string) => graphValue.parse(JSON.parse(raw));
type CliCall = (args: string[]) => Promise<GraphValue>;
const applyEvidence = defineEntityTestOperation("graph.apply-evidence", graphValue);
const deleteUseCase = defineOperation<GraphValue, GraphValue>("use-case.delete", (raw) => graphValue.parse(raw));
const listSystems = defineOperation<GraphValue, GraphValue>("software-system.list", (raw) => graphValue.parse(raw));
const mcpReply = z.object({ structuredContent: graphValue.optional() });
const valueReply = z.object({ value: graphValue });
async function waitFor<T>(tryOnce: () => Promise<T | undefined>) {
  const stop = Date.now() + 15_000;
  while (Date.now() < stop) {
    const result = await tryOnce();
    if (result !== undefined) return result;
    await Bun.sleep(150);
  }
  throw new Error("Test server or pairing prompt unavailable");
}

type Post = (path: string, input: GraphValue, headers?: Record<string, string>) => Promise<Response>;
async function pair(
  post: Post,
  auth: string,
  pairing: { stderr: ReadableStream<Uint8Array>; exited: Promise<number> },
) {
  const stream = pairing.stderr.getReader();
  const prompt = await stream.read();
  const code = new TextDecoder().decode(prompt.value).match(/code: ([\w.-]+)/)?.[1];
  assert.ok(code);
  const pending = await post(
    "/api/operations/invoke?name=auth.pairing.pending",
    {},
    { cookie: auth, origin, "x-madarch-request": "invoke" },
  );
  assert.equal(pending.status, 200);
  const snapshot = (await pending.json()) as { value: { code: string } };
  assert.equal(snapshot.value.code, code);
  assert.equal((await post("/api/pairing/approve", { code }, { origin })).status, 403);
  assert.equal((await post("/api/pairing/approve", { code }, { cookie: auth })).status, 403);
  assert.equal(
    (await post("/api/pairing/approve", { code }, { origin: "https://foreign.invalid", cookie: auth })).status,
    403,
  );
  assert.equal((await post("/api/pairing/approve", { code, name: "Test CLI" }, { origin, cookie: auth })).status, 200);
  assert.equal(await pairing.exited, 0);
}
function assertEvidenceRefusal(result: GraphValue | undefined) {
  const refusal = z.object({ outcome: z.string(), gaps: z.array(z.object({ code: z.string() })) }).parse(result);
  assert.equal(refusal.outcome, "rolled_back", JSON.stringify(result));
  assert.equal(refusal.gaps[0]?.code, "unverified_evidence");
}

async function verifyEvidenceIntake(call: CliCall, env: NodeJS.ProcessEnv) {
  const name = "service.upsert";
  const input = { name: "Unsupported service", requestId: "unsupported-cli" };
  assertEvidenceRefusal(await call(["invoke", name, JSON.stringify(input)]));
  const write = { operation: name, input: { ...input, evidence: "@local:proof:statement" } };
  const batchName = applyEvidence.name;
  const batch = { writes: [write] };
  const expected = {
    outcome: "rolled_back",
    failure: { index: 0, operation: name, code: "unresolved_local_reference" },
  };
  const localized = {
    ...expected,
    failure: { ...expected.failure, message: "The local reference must point to an earlier labeled write" },
  };
  assert.deepEqual(await call(["invoke", batchName, JSON.stringify(batch)]), localized);
  await withMcpProcess([binary], env, async (request) => {
    const invoke = async (name: string, input: object) => {
      const result = await request("tools/call", { name: "operations.invoke", arguments: { name, input } });
      return mcpReply.parse(result).structuredContent;
    };
    assertEvidenceRefusal(await invoke(name, { ...input, requestId: "unsupported-mcp" }));
    assert.deepEqual(await invoke(batchName, batch), localized);
  });
}
async function seedSourceEvidence(post: Post, auth: string) {
  const invoke = async (operation: { readonly name: string }, input: GraphValue) => {
    const res = await post(`/api/operations/invoke?name=${operation.name}`, input, {
      cookie: auth,
      origin,
      "x-madarch-request": "invoke",
    });
    assert.equal(res.status, 200, `${operation.name}: ${await res.clone().text()}`);
    return valueReply.parse(await res.json()).value;
  };
  await invoke(fillRun, { source: { kind: "git-repo", revision: "HEAD" } });
  const search = (await invoke(graphOperation.search, { type: "symbol", fields: { name: "search" } })) as {
    items: Array<{ id: string }>;
  };
  const sourceId = search.items[0]?.id;
  assert.ok(sourceId, "expected seeded source symbol");
  const found = z
    .object({ text: z.string(), evidence: graphRow })
    .parse(await invoke(graphOperation.text, { id: sourceId, lineStart: 1, lineEnd: 1 }));
  return {
    sourceId,
    evidence: {
      source: found.evidence["source"],
      path: found.evidence["path"],
      commitSha: found.evidence["commitSha"],
      verifiedAt: found.evidence["verifiedAt"],
      lineStart: found.evidence["lineStart"],
      lineEnd: found.evidence["lineStart"],
      digest: new Bun.CryptoHasher("sha256").update(found.text).digest("hex"),
    },
  };
}
function statementWrites(name: string, statementId: string, sourceId: string, evidence: GraphRow) {
  return [
    {
      operation: "statement.upsert",
      input: {
        requestId: "statement-flight",
        name,
        page: "fill",
        section: null,
        order: 0,
        text: "Traveller books a flight",
        language: "en",
        author: "cli",
        authorKind: "agent",
        availability: "available",
        support: "supported",
        acceptance: "proposed",
        freshness: "fresh",
        staleReason: null,
      },
    },
    {
      operation: "statement.relation.link",
      input: {
        requestId: "statement-flight-ground",
        relationType: "grounded-in",
        fromId: statementId,
        toId: sourceId,
        evidence,
      },
    },
  ];
}
async function groundStatement(call: CliCall, post: Post, auth: string) {
  const { sourceId, evidence } = await seedSourceEvidence(post, auth);
  const name = "First flight";
  const statementId = await entityId("statement", [name, null]);
  const writes = statementWrites(name, statementId, sourceId, evidence);
  const batch = (await call(["invoke", applyEvidence.name, JSON.stringify({ writes })])) as { outcome: string };
  assert.equal(batch.outcome, "committed", JSON.stringify(batch));
  return statementId;
}
async function deleteViaMcp(env: NodeJS.ProcessEnv, id: string, version: number) {
  await withMcpProcess([binary], env, async (request) => {
    const result = await request("tools/call", {
      name: "operations.invoke",
      arguments: { name: deleteUseCase.name, input: { id, expectedVersion: version, requestId: "remove" } },
    });
    assert.deepEqual(mcpReply.parse(result).structuredContent, { outcome: "committed" }, JSON.stringify(result));
  });
}
async function verifyCrud(call: CliCall, ownerId: string, post: Post, auth: string, env: NodeJS.ProcessEnv) {
  const { operations: descriptions } = (await call(["list", "--prefix", "use-case."])) as { operations: string[] };
  const { operations: systemOps } = (await call(["list", "--prefix", "software-system."])) as { operations: string[] };
  assert.ok(
    Array.isArray(descriptions) &&
      descriptions.includes(deleteUseCase.name) &&
      Array.isArray(systemOps) &&
      systemOps.includes(listSystems.name) &&
      !descriptions.includes(startOperations.create.name),
  );
  const systems = (await call(["invoke", listSystems.name, "{}"])) as { items: Array<{ id: string }> };
  assert.ok(systems.items.some(({ id }) => id === ownerId));
  const statementId = await groundStatement(call, post, auth);
  const made = (await call([
    "invoke",
    "use-case.create",
    JSON.stringify({
      ...payload,
      ownerId,
      evidence: statementId,
      participants: JSON.stringify([{ id: "traveller", label: "Traveller", targetRef: ownerId }]),
    }),
  ])) as {
    value: { entity: { id: string; version: number } };
  };
  const { id, version } = made.value.entity;
  assert.ok(await call(["ls", "--json"]));
  assert.ok(await call(["show", id, "--json"]));
  await deleteViaMcp(env, id, version);
  assert.equal(await call(["invoke", "use-case.get", JSON.stringify({ id })]), null);
}
async function rePair(
  env: NodeJS.ProcessEnv,
  auth: string,
  post: Post,
  command: (args: string[]) => ReturnType<typeof pairCommand>,
) {
  const profile = join(env.XDG_CONFIG_HOME ?? "", "madarch/cli-profiles/active.json");
  const repoint = async () => {
    const pairing = command(["connect"]);
    try {
      await pair(post, auth, pairing);
    } finally {
      pairing.kill();
    }
    assert.equal(statSync(profile).mode & 0o777, 0o600);
    const parsed = JSON.parse(readFileSync(profile, "utf8")) as { origin: string; token: string; expiresAt: string };
    assert.equal(parsed.origin, origin);
    assert.match(parsed.token, /^client\./);
    assert.ok(Date.parse(parsed.expiresAt) > Date.now());
    return parsed.token;
  };
  const first = await repoint();
  chmodSync(profile, 0o644);
  const second = await repoint();
  assert.ok(first !== second);
  assert.equal(
    (await fetch(origin + "/api/operations", { headers: { authorization: `Bearer ${first}` } })).status,
    401,
  );
  return second;
}
function pairCommand(env: NodeJS.ProcessEnv, args: string[]) {
  return Bun.spawn([binary, ...args, "--api-url", origin], {
    env: { ...env, MADARCH_PG_URL: "unused-client-pg-url", MADARCH_GRAPH: "memory" },
    stdout: "pipe",
    stderr: "pipe",
  });
}
async function createSystem(post: Post, authorization: string) {
  const response = await post(
    "/api/operations/invoke?name=software-system.create",
    { name: "Booking", requestId: "system" },
    { cookie: authorization, origin, "x-madarch-request": "invoke" },
  );
  assert.equal(response.status, 200);
  return ((await response.json()) as { value: { value: { entity: { id: string } } } }).value.value.entity.id;
}
async function pairMcp(env: NodeJS.ProcessEnv, auth: string, post: Post) {
  const pairing = pairCommand(env, ["connect-mcp"]);
  try {
    await pair(post, auth, pairing);
  } finally {
    pairing.kill();
  }
}
async function auditAgent(post: Post, cookie: string) {
  const response = await post(
    "/api/operations/invoke?name=events.list",
    { topic: "operation.receipt", technical: true },
    {
      cookie,
      origin,
      "x-madarch-request": "invoke",
    },
  );
  assert.equal(response.status, 200);
  const { value } = (await response.json()) as {
    value: { items: { audit?: import("../../packages/contracts/audit/src/index.ts").Audit }[] };
  };
  const audit = value.items.find(({ audit }) => audit?.actor.kind === "agent" && audit.via === "cli")?.audit;
  assert.ok(audit?.actor.id);
  assert.ok(audit.issuedBy);
  assert.ok(audit.effectivePrincipal.scope.actions?.includes("create"));
  return audit.actor.id;
}
async function verifyRevocation(post: Post, auth: string, machine: Record<string, string>) {
  const actorId = await auditAgent(post, auth);
  assert.equal((await post("/api/pairing/revoke", { actorId }, { cookie: auth, origin })).status, 200);
  assert.equal((await fetch(origin + "/api/operations", { headers: machine })).status, 401);
  assert.equal(await auditAgent(post, auth), actorId);
}
async function verifyMissingOwner(env: NodeJS.ProcessEnv) {
  const invalid = pairCommand(env, ["invoke", "use-case.create", JSON.stringify(payload)]);
  const diagnostic = await new Response(invalid.stdout).text();
  assert.equal(await invalid.exited, 1);
  assert.deepEqual(parse(diagnostic), { code: "owner_id_required", error: "Invalid input: ownerId is required" });
}
async function verifyWriteRefusal(env: NodeJS.ProcessEnv, post: Post, machine: Record<string, string>) {
  const operation = "statement.upsert";
  const [statement] = statementWrites("Rejected", "unused", "unused", {});
  assert.ok(statement);
  const input = { ...statement.input, acceptance: "accepted" };
  const expected = { code: "agent_changes_must_be_proposed", error: "Agent changes must be proposed" };
  const path = `/api/operations/invoke?name=${operation}`;
  const denied = await post(path, input, { ...machine, "accept-language": "en" });
  assert.equal(denied.status, 422);
  assert.deepEqual(await denied.json(), expected);
  const russian = { ...expected, error: "Изменения агента должны быть предложениями" };
  assert.deepEqual(await (await post(path, input, { ...machine, "accept-language": "ru-RU" })).json(), russian);
  const cli = pairCommand({ ...env, LC_ALL: "ru_RU.UTF-8" }, ["invoke", operation, JSON.stringify(input)]);
  const output = await new Response(cli.stdout).text();
  assert.equal(await cli.exited, 1);
  assert.deepEqual(parse(output), russian);
  const batchPath = "/api/operations/invoke?name=graph.apply-evidence";
  const batch = await post(batchPath, { writes: [{ operation, input }] }, machine);
  assert.equal(batch.status, 200);
  assert.deepEqual(await batch.json(), {
    value: { outcome: "rolled_back", failure: { index: 0, operation, code: expected.code, message: expected.error } },
  });
  await verifyValidation(env, post, machine, operation, input);
}

async function verifyValidation(
  env: NodeJS.ProcessEnv,
  post: Post,
  machine: Record<string, string>,
  operation: string,
  input: object,
) {
  const batchPath = "/api/operations/invoke?name=graph.apply-evidence";
  const invalid = { ...input, requestId: 42 };
  const invalidBatch = await post(batchPath, { writes: [{ operation, input: invalid }] }, machine);
  const { value } = (await invalidBatch.json()) as { value: { failure: { code: string; issues: { path: string }[] } } };
  assert.equal(value.failure.code, "validation");
  assert.ok(value.failure.issues.some(({ path }) => path === "$.requestId"));
  const invalidCli = pairCommand(env, ["invoke", operation, JSON.stringify(invalid)]);
  const diagnostic = (await new Response(invalidCli.stdout).json()) as {
    code: string;
    error: string;
    issues: { path: string }[];
  };
  assert.equal(await invalidCli.exited, 1);
  assert.equal(diagnostic.code, "validation");
  assert.match(diagnostic.error, /expected string/);
  assert.ok(diagnostic.issues.some(({ path }) => path === "$.requestId"));
}

async function verifyLocalizedEvidence(env: NodeJS.ProcessEnv, post: Post, machine: Record<string, string>) {
  const evidenceOp = "service.upsert";
  const evidenceInput = { name: "No proof", requestId: "unverified-ru" };
  const refusal = await post(`/api/operations/invoke?name=${evidenceOp}`, evidenceInput, {
    ...machine,
    "accept-language": "en;q=0.2, ru-RU;q=1",
  });
  const result = (await refusal.json()) as { value: { outcome: string; gaps: { code: string; message: string }[] } };
  assertEvidenceRefusal(result.value);
  assert.equal(result.value.gaps[0]?.message, "Для записи требуется проверенное основание");
  const evidenceCli = pairCommand({ ...env, LC_ALL: "ru_RU.UTF-8" }, [
    "invoke",
    evidenceOp,
    JSON.stringify(evidenceInput),
  ]);
  assert.deepEqual(await new Response(evidenceCli.stdout).json(), result.value);
  assert.equal(await evidenceCli.exited, 0);
}

async function verifyWriteDiagnostics(
  call: CliCall,
  env: NodeJS.ProcessEnv,
  post: Post,
  machine: Record<string, string>,
) {
  await verifyWriteRefusal(env, post, machine);
  await verifyLocalizedEvidence(env, post, machine);
  await verifyEvidenceIntake(call, env);
}

async function verifyServer(env: NodeJS.ProcessEnv, auth: string, post: Post, evidenceOnly: boolean) {
  const command = (args: string[]) => pairCommand(env, args);
  const call = async (args: string[]) => {
    const proc = command(args);
    const text = await new Response(proc.stdout).text();
    assert.equal(await proc.exited, 0, text);
    return parse(text);
  };
  await waitFor(async () => ((await fetch(origin + "/health").catch(() => undefined))?.ok ? true : undefined));
  assert.equal((await fetch(origin + "/api/operations")).status, 401);
  const boot = await post(
    "/api/operations/invoke?name=workspace.create",
    { name: "First", template: "product-management" },
    {
      cookie: auth,
      origin,
      "x-madarch-request": "invoke",
    },
  );
  assert.equal(boot.status, 200);
  const second = await rePair(env, auth, post, command);
  const machine = { authorization: `Bearer ${second}`, "x-madarch-request": "invoke" };
  assert.equal((await post("/api/operations/invoke?name=workspace.create", { name: "Denied" }, machine)).status, 404);
  await pairMcp(env, auth, post);
  if (evidenceOnly) return verifyWriteDiagnostics(call, env, post, machine);
  await verifyMissingOwner(env);
  await verifyCrud(call, await createSystem(post, auth), post, auth, env);
  await verifyRevocation(post, auth, machine);
  assert.equal(
    (
      await post(
        "/api/operations/invoke?name=workspace.create",
        { name: "Second" },
        { cookie: auth, origin, "x-madarch-request": "invoke" },
      )
    ).status,
    200,
  );
  assert.equal((await fetch(origin + "/api/operations", { headers: machine })).status, 401);
}
async function ownerLogin(approval: string | undefined, post: Post) {
  await waitFor(async () => ((await fetch(origin + "/health").catch(() => undefined))?.ok ? true : undefined));
  const state = await fetch(origin + "/api/auth/local");
  assert.deepEqual(await state.json(), {
    configured: true,
    requiresSecret: approval !== undefined,
    authenticated: false,
  });
  if (approval) assert.equal((await post("/api/auth/local", {}, { origin })).status, 401);
  assert.equal((await post("/api/auth/local", { secret: approval })).status, 403);
  const session = await post("/api/auth/local", { secret: approval }, { origin });
  assert.equal(session.status, 204);
  assert.match(session.headers.get("set-cookie") ?? "", /; HttpOnly; SameSite=Lax/);
  const auth = session.headers.get("set-cookie")?.split(";")[0];
  assert.ok(auth);
  assert.equal(
    (await post("/api/operations/invoke?name=workspace.create", {}, { origin, "x-madarch-request": "invoke" })).status,
    401,
  );
  assert.equal(
    (await post("/api/operations/invoke?name=workspace.create", {}, { cookie: auth, "x-madarch-request": "invoke" }))
      .status,
    403,
  );
  return auth;
}
async function verifyPairing(approval: string | undefined, evidenceOnly = false) {
  const root = mkdtempSync(join(tmpdir(), "madarch-pairing-"));
  const fixture = approval === undefined ? makeMdFixture() : undefined;
  const env = {
    ...process.env,
    LC_ALL: "C",
    MADARCH_HOME: root,
    XDG_CONFIG_HOME: root,
    MADARCH_WEB_PORT: String(port),
    MADARCH_PAIRING_APPROVAL: approval,
    MADARCH_WEB_HOST: hostname,
    MADARCH_ALLOW_INSECURE_HTTP: undefined,
    MADARCH_WEB_ORIGIN: origin,
    ...(fixture ? { MADARCH_FILL_SOURCE_ROOT: fixture.dir } : {}),
  };
  const server = Bun.spawn([binary, "serve", "--no-open"], {
    env: { ...env, MADARCH_PG_URL: db },
    stdout: "ignore",
    stderr: "inherit",
  });
  const post = (path: string, input: GraphValue, headers?: Record<string, string>) =>
    fetch(origin + path, {
      method: "POST",
      body: JSON.stringify(input),
      headers: { "content-type": "application/json", ...headers },
    });
  try {
    const auth = await ownerLogin(approval, post);
    if (approval === undefined) await verifyServer(env, auth, post, evidenceOnly);
  } finally {
    server.kill();
    await server.exited;
    fixture?.cleanup();
    rmSync(root, { recursive: true, force: true });
  }
}

for (const approval of [undefined, crypto.randomUUID()]) {
  void test(
    approval
      ? "compiled server requires the configured owner secret"
      : "compiled CLI and MCP pair after one-click owner sign-in",
    { skip: !db, timeout: 60_000 },
    () => verifyPairing(approval),
  );
}

void test("paired CLI and MCP report evidence and local-reference failures", { skip: !db, timeout: 60_000 }, () =>
  verifyPairing(undefined, true),
);
