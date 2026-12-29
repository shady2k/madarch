import assert from "node:assert/strict";
import { test } from "node:test";
import {
  operationReceipts,
  type OperationReceipt,
  type ReceiptSink,
} from "../packages/contracts/operation-receipt/src/index.ts";
import {
  operations,
  PublicOperationError,
  scopedOperations,
  type OperationProvider,
  type RuleAuthority,
  type RunPrincipal,
} from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import {
  buildReceipt,
  redactResponseValue,
  safeArgsFrom,
  sanitizeErrorMessage,
} from "../packages/operation-scope/src/index.ts";
import { evidenceBatchSchema } from "../plugins/data/graph-operations/src/graph-operations.operation-schemas.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { emptySchema } from "../plugins/platform/workspace/src/workspace.operation-schemas.ts";

const testValidator = { compile: () => () => {}, assertInput: () => {} };

const tok: ServiceToken<OperationProvider> = { name: "pol.ops", version: "1.0.0" };
const makeAuth = (runId: string, over: Partial<RunPrincipal> = {}): RuleAuthority => {
  const rp: RunPrincipal = {
    runId,
    workspaceId: "ws-pol",
    automationId: "rule-pol",
    principalId: "actor-pol",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    allowedOperations: ["pol.read", "pol.write", "pol.fail"],
    writeOperations: ["pol.write", "pol.fail"],
    ...over,
  };
  return { ruleId: "rule-pol", workspaceId: "ws-pol", principalId: "actor-pol", runId, runPrincipal: rp };
};
const makeHost = (sig?: AbortSignal) => ({
  current: () => ({
    principal: { id: "actor-pol" },
    workspaceId: "ws-pol",
    revision: "1",
    permissions: ["pol.read", "pol.write"],
    opaque: undefined,
    signal: sig ?? new AbortController().signal,
  }),
  subscribe: () => () => {},
});
const readWithResponse: NonNullable<OperationProvider["operations"][number]["handler"]> = (input) => {
  if (Object.hasOwn((input ?? {}) as object, "invalid"))
    throw new PublicOperationError("validation", "SELECT secret FROM private_data");
  return Promise.resolve({ ok: true, token: "private-response-token" });
};
const makeOpsPlugin = (onWrite: () => void, abortAfter?: AbortController): Plugin => ({
  manifest: { version: "0.1.0", id: "pol-prov", requires: [], provides: [tok] },
  setup: (ctx) =>
    void ctx.provide(tok, {
      owner: "pol",
      prefix: "pol",
      operations: [
        {
          name: "pol.read",
          description: "read",
          permission: "pol.read",
          mode: "read",
          inputSchema: emptySchema,
          optionalInput: true as const,
          handler: readWithResponse,
        },
        {
          name: "pol.write",
          description: "write",
          permission: "pol.write",
          mode: "write",
          inputSchema: emptySchema,
          optionalInput: true,
          handler: () => (onWrite(), abortAfter?.abort(), Promise.resolve({ outcome: "committed", value: { ok: 1 } })),
        },
        {
          name: "pol.fail",
          description: "fail",
          permission: "pol.write",
          mode: "write",
          inputSchema: emptySchema,
          optionalInput: true,
          handler: () => Promise.reject(new Error("boom")),
        },
      ],
    }),
});
const makeKernel = (
  opsPlugin: Plugin,
  prov: Plugin,
  extra: Plugin[] = [],
  sinkGrant: Plugin["manifest"]["provides"] = [],
) =>
  createKernel({
    plugins: [prov, ...extra, opsPlugin],
    grants: {
      "pol-prov": { read: [], provide: [tok] },
      operations: { read: [tok, ...sinkGrant], provide: [operations, scopedOperations] },
    },
  });
const scInvoke = (k: ReturnType<typeof makeKernel>, auth: RuleAuthority, op: string, inp: unknown, sig?: AbortSignal) =>
  k.use(scopedOperations, (sc) =>
    sc.invoke(auth, ["pol.read", "pol.write"], op, inp, sig ?? new AbortController().signal, () => undefined),
  );

void test("createOperations rejects mutually exclusive receiptSinkToken and onReceipt and missing required sink", async () => {
  const host = makeHost();
  const sink: ReceiptSink = { append: () => undefined };
  assert.throws(
    () => createOperations({ host, receiptSinkToken: operationReceipts, onReceipt: sink }),
    /Cannot combine/,
  );
  const k = makeKernel(
    createOperations({ host, ruleHost: () => host, receiptSinkToken: operationReceipts }),
    makeOpsPlugin(() => undefined),
    [],
    [operationReceipts],
  );
  try {
    await k.start();
    assert.equal(k.health().ready, false);
    await assert.rejects(() => k.use(operations, (o) => o.list()));
  } finally {
    await k.stop();
  }
  const op = createOperations({ host, ruleHost: () => host, receiptSinkToken: operationReceipts });
  const fakeCtx = {
    get: () => undefined,
    provide: () => () => {},
    effect: () => () => {},
    log: { log: () => {} },
    withSpan: <T>(_n: string, f: () => T | Promise<T>) => Promise.resolve(f()),
    signal: new AbortController().signal,
  };
  assert.throws(() => op.setup(fakeCtx), /Receipt sink service unavailable/);
});

void test("without sink, plain ops and scoped reads work while scoped writes fail closed before handler", async () => {
  let writes = 0;
  const host = makeHost();
  const k = makeKernel(
    createOperations({
      host,
      validator: testValidator,
      ruleHost: () => host,
      providers: [{ token: tok, owner: "pol", prefix: "pol" }],
    }),
    makeOpsPlugin(() => (writes += 1)),
  );
  await k.start();
  try {
    assert.deepEqual(await k.use(operations, (o) => o.invoke("pol.write", {})), {
      outcome: "committed",
      value: { ok: 1 },
    });
    assert.deepEqual(await scInvoke(k, makeAuth("r-read"), "pol.read", {}), {
      ok: true,
      token: "private-response-token",
    });
    assert.equal(writes, 1);
    await assert.rejects(() => scInvoke(k, makeAuth("r-write"), "pol.write", {}), /Receipt sink required/);
    assert.equal(writes, 1);
  } finally {
    await k.stop();
  }
});

void test("audit failure and post-commit abort preserve committed outcome, never retry, and never log receipt contents", async () => {
  let [writes, seenSigAborted] = [0, true];
  const [ac, logs] = [new AbortController(), [] as { message: string; fields: Readonly<Record<string, unknown>> }[]];
  const host = makeHost();
  const failingSink: ReceiptSink = {
    append(_r, sig) {
      seenSigAborted = sig.aborted;
      return Promise.reject(new Error("sk-do-not-log-this"));
    },
  };
  const k = makeKernel(
    createOperations({
      host,
      validator: testValidator,
      ruleHost: () => host,
      providers: [{ token: tok, owner: "pol", prefix: "pol" }],
      onReceipt: failingSink,
    }),
    makeOpsPlugin(() => (writes += 1), ac),
  );
  k.observability.logs.subscribe((e) => void logs.push(e));
  await k.start();
  try {
    const res = await scInvoke(k, makeAuth("r-abort-ok"), "pol.write", { secret: "top-secret-val" }, ac.signal);
    assert.deepEqual(res, { outcome: "committed" });
    assert.deepEqual([writes, seenSigAborted], [1, false]);
    const entry = logs.find((l) => l.message === "operation.receipt append failed");
    assert.ok(entry);
    assert.deepEqual(
      [entry.fields.operation, entry.fields.outcome, entry.fields.reason],
      ["pol.write", "committed", "append_failed"],
    );
    assert.doesNotMatch(JSON.stringify(logs), /top-secret-val|sk-do-not-log-this/);
  } finally {
    await k.stop();
  }
});

void test("failed handler emits rolled_back receipt without data from opaque parsers", async () => {
  const seen: OperationReceipt[] = [];
  const host = makeHost();
  const k = makeKernel(
    createOperations({
      host,
      validator: testValidator,
      ruleHost: () => host,
      providers: [{ token: tok, owner: "pol", prefix: "pol" }],
      onReceipt: { append: (r) => void seen.push(r) },
    }),
    makeOpsPlugin(() => undefined),
  );
  await k.start();
  try {
    await assert.rejects(() =>
      scInvoke(k, makeAuth("r-fail"), "pol.fail", { password: "pw1", token: "tok1", maxTokens: 50 }),
    );
    assert.deepEqual([seen.length, seen[0]?.outcome], [1, "rolled_back"]);
    const raw = JSON.stringify(seen[0]);
    assert.doesNotMatch(raw, /pw1|tok1/);
    assert.equal(seen[0]?.safeArgs, null);
  } finally {
    await k.stop();
  }
});

void test("audit projects declared nested fields and drops secrets and unknown keys", async () => {
  const schema = {
    type: "object",
    additionalProperties: false,
    properties: { nested: { type: "object", properties: { api_key: { type: "string" }, note: { type: "string" } } } },
  } as const;
  const safeArgs = safeArgsFrom(schema, undefined, { nested: { api_key: "hidden", note: "ok", unknown: "omit" } });
  assert.deepEqual(safeArgs, { nested: { note: "ok" } });
  const built = await buildReceipt(
    { id: "audit", workspaceId: "ws", operation: "pol.write", mode: "write", outcome: "committed", safeArgs },
    { secret: "res-secret" },
  );
  assert.doesNotMatch(JSON.stringify(built), /hidden|omit|res-secret/);
  assert.match(built.resultDigest, /^[a-f0-9]{64}$/);
});

function assertReceiptSpans(seen: OperationReceipt[]) {
  for (const receipt of seen) {
    assert.ok(receipt.traceId);
    assert.ok(receipt.requestId);
    assert.ok(receipt.spanId);
    assert.ok(receipt.parentSpanId);
    assert.ok(typeof receipt.durationMs === "number" && receipt.durationMs >= 0);
  }
  assert.equal(new Set(seen.map((receipt) => receipt.spanId)).size, seen.length);
}

void test("audit retains safe inputs from graph.apply-evidence writes", () => {
  const input = {
    name: "Service",
    note: "Bearer testcredential",
    api_key: "hidden",
    evidence: { lines: [1, 2], verified: true, token: "hidden" },
  };
  const operation = "service.upsert";
  assert.deepEqual(
    safeArgsFrom(evidenceBatchSchema, undefined, {
      writes: [
        { operation, input },
        { operation, input },
      ],
    }),
    {
      writes: Array.from({ length: 2 }, () => ({
        operation,
        input: { name: "Service", note: "[REDACTED]", evidence: { lines: [1, 2], verified: true } },
      })),
    },
  );
});

void test("audit omits unresolved, cyclic and overly deep reference branches", () => {
  const ref = (name: string) => ({ $ref: "#/definitions/" + name });
  const definitions = Object.fromEntries(
    Array.from({ length: 25 }, (_, depth) => [
      "step" + String(depth),
      depth === 0 ? { type: "string" } : ref("step" + String(depth - 1)),
    ]),
  );
  const schema = {
    type: "object",
    additionalProperties: false,
    definitions: { ...definitions, cycle: ref("loop"), loop: ref("cycle") },
    properties: {
      shallow: ref("step22"),
      deep: ref("step23"),
      cyclic: ref("cycle"),
      missing: ref("missing"),
      external: { $ref: "https://example.test/schema" },
    },
  } as const;
  assert.deepEqual(
    safeArgsFrom(schema, undefined, { shallow: "ok", deep: "omit", cyclic: "omit", missing: "omit", external: "omit" }),
    { shallow: "ok" },
  );
});

void test("receipts retain only safe response summaries and distinguish client cancellation", async () => {
  const seen: OperationReceipt[] = [];
  const host = makeHost();
  const k = makeKernel(
    createOperations({
      host,
      validator: testValidator,
      providers: [{ token: tok, owner: "pol", prefix: "pol" }],
      onReceipt: { append: (r) => void seen.push(r) },
    }),
    makeOpsPlugin(() => undefined),
  );
  await k.start();
  try {
    await k.use(operations, async (o) => {
      await assert.rejects(() => o.invoke("pol.read", {}, AbortSignal.abort()), /Aborted/);
      await assert.rejects(() => o.invoke("pol.read", { invalid: true }), PublicOperationError);
      await assert.rejects(() => o.invoke("pol.missing", {}), /Operation not found/);
      await o.invoke("pol.read", {});
    });
    assert.deepEqual(
      seen.map(({ outcome, response }) => [outcome, response]),
      [
        ["aborted", { kind: "aborted" }],
        ["failed", { kind: "validation" }],
        ["denied", { kind: "denied" }],
        ["committed", { kind: "object", body: { ok: true, token: "[REDACTED]" } }],
      ],
    );
    assertReceiptSpans(seen);
    assert.doesNotMatch(JSON.stringify(seen), /private_data|private-response-token/);
    assert.notEqual(seen[1]?.resultDigest, "74234e98afe7498fb5daf1f36ac2d78acc339464f950703b8c019892f982b90b");
  } finally {
    await k.stop();
  }
});

void test("receipt response redacts only sensitive fields and auth.* one-time codes", () => {
  const input = {
    id: "item-1",
    code: "KEEP_IN_NON_AUTH",
    totalTokens: 120,
    token: "t-1",
    accessToken: "a-1",
    refreshToken: "r-1",
    secret: "s-1",
    apiKey: "k-1",
    password: "p-1",
    authorization: "Bearer secret-val-1234",
    cookie: "sid=abc",
  };
  const nonAuth = redactResponseValue(input, "task.get");
  assert.deepEqual(nonAuth.body, {
    ...input,
    token: "[REDACTED]",
    accessToken: "[REDACTED]",
    refreshToken: "[REDACTED]",
    secret: "[REDACTED]",
    apiKey: "[REDACTED]",
    password: "[REDACTED]",
    authorization: "[REDACTED]",
    cookie: "[REDACTED]",
  });
  assert.equal(nonAuth.truncated, undefined);
  const authRes = redactResponseValue(
    { name: "cli", code: "ABCD-1234", pairingCode: "123456", otp: "999999", nested: { userCode: "XY-12" } },
    "auth.pairing.hint",
  );
  assert.deepEqual(authRes.body, {
    name: "cli",
    code: "[REDACTED]",
    pairingCode: "[REDACTED]",
    otp: "[REDACTED]",
    nested: { userCode: "[REDACTED]" },
  });
});

void test("receipt response preserves non-secret fields, formatted JSON strings, and shared references", () => {
  const formattedJson = '{\n  "title": "Alpha",\n  "tokenType": "Bearer",\n  "secretCount": 0\n}';
  const formattedWithSecret = '{\n  "title": "Alpha",\n  "token": "secret-tok"\n}';
  const shared = { status: "ok", tokenType: "jwt" };
  const cyclic: Record<string, unknown> = { name: "root" };
  cyclic.self = cyclic;

  const res = redactResponseValue(
    {
      tokenType: "Bearer",
      secretCount: 3,
      note: 'tokenType: "Bearer", secretCount=0',
      formattedJson,
      formattedWithSecret,
      before: shared,
      after: shared,
      cyclic,
    },
    "task.get",
  );
  assert.deepEqual(res.body, {
    tokenType: "Bearer",
    secretCount: 3,
    note: 'tokenType: "Bearer", secretCount=0',
    formattedJson,
    formattedWithSecret: '{\n  "title": "Alpha",\n  "token": "[REDACTED]"\n}',
    before: { status: "ok", tokenType: "jwt" },
    after: { status: "ok", tokenType: "jwt" },
    cyclic: { name: "root", self: "[Circular]" },
  });
});

void test("receipt response truncates oversized bodies with valid UTF-8 preview", async () => {
  const built = await buildReceipt(
    {
      id: "r-big",
      workspaceId: "ws",
      operation: "task.list",
      mode: "read",
      outcome: "committed",
      safeArgs: null,
      response: { kind: "object" },
    },
    { text: "Привет мир! ".repeat(50) },
    128,
  );
  const { response } = built;
  assert.ok(response);
  assert.equal(response.truncated, true);
  assert.equal(typeof response.body, "string");
  assert.ok((response.originalBytes ?? 0) > 128);
  assert.ok(new TextEncoder().encode(response.body as string).byteLength <= 128);
  assert.doesNotMatch(response.body as string, /\uFFFD$/);
});

void test("receipt response escapes U+0000 in strings, keys, and nested JSON for PostgreSQL jsonb", () => {
  const res = redactResponseValue(
    {
      text: "before\0after",
      "bad\0key": "val\0",
      nestedJson: '{\n  "msg": "x\\u0000y"\n}',
      literalEscape: "already\\u0000escaped",
    },
    "workspace.current",
  );
  assert.deepEqual(res.body, {
    text: "before\\u0000after",
    "bad\\u0000key": "val\\u0000",
    nestedJson: '{\n  "msg": "x\\\\u0000y"\n}',
    literalEscape: "already\\u0000escaped",
  });
  assert.doesNotMatch(JSON.stringify(res.body), /(?<!\\)(?:\\\\)*\\u0000/i);
  assert.equal((res.body as Record<string, string>).text?.includes("\0"), false);
});

function makeRenderErrorKernel(seen: OperationReceipt[]) {
  const host = makeHost();
  const errTok: ServiceToken<OperationProvider> = { name: "pol.err", version: "1.0.0" };
  const handler = () =>
    Promise.reject(
      Object.assign(
        new Error(
          "Archify renderer failed: component-label-overflow token=super-secret-value Bearer abcdef123456 /home/dev/.ssh/id_rsa",
        ),
        { code: "E_RENDER" },
      ),
    );
  const op = {
    name: "err.render",
    description: "render",
    permission: "pol.read",
    mode: "read" as const,
    inputSchema: emptySchema,
    optionalInput: true as const,
    handler,
  };
  const errPlugin: Plugin = {
    manifest: { version: "0.1.0", id: "pol-err", requires: [], provides: [errTok] },
    setup: (ctx) => void ctx.provide(errTok, { owner: "pol", prefix: "err", operations: [op] }),
  };
  return createKernel({
    plugins: [
      errPlugin,
      createOperations({
        host,
        validator: testValidator,
        providers: [{ token: errTok, owner: "pol", prefix: "err" }],
        onReceipt: { append: (r) => void seen.push(r) },
      }),
    ],
    grants: { "pol-err": { read: [], provide: [errTok] }, operations: { read: [errTok], provide: [operations] } },
  });
}

void test("internal handler failures keep sanitized message and safe code in operation.receipt", async () => {
  const seen: OperationReceipt[] = [];
  const k = makeRenderErrorKernel(seen);
  await k.start();
  try {
    await assert.rejects(() => k.use(operations, (o) => o.invoke("err.render", {})), /Operation failed/);
    const [receipt] = seen;
    assert.ok(receipt);
    assert.equal(receipt.outcome, "failed");
    assert.ok(receipt.response);
    assert.equal(receipt.response.kind, "internal");
    assert.equal(receipt.response.code, "E_RENDER");
    const message = receipt.response.message ?? "";
    assert.match(message, /Archify renderer failed: component-label-overflow/);
    assert.match(message, /\[REDACTED\]/);
    assert.match(message, /\[REDACTED_PATH\]/);
    assert.doesNotMatch(message, /super-secret-value|abcdef123456|id_rsa/);
  } finally {
    await k.stop();
  }
});

void test("sanitizeErrorMessage redacts tokens, secret paths, and truncates long messages", () => {
  const msg = sanitizeErrorMessage(
    new Error(
      `Failed reading /etc/secrets/api.key and C:\\Users\\dev\\.aws\\credentials with sk-1234567890abcdef and api_key="my-key"`,
    ),
  );
  assert.ok(msg);
  assert.doesNotMatch(msg, /api\.key|credentials|sk-1234567890abcdef|my-key/);
  assert.match(msg, /\[REDACTED_PATH\]/);
  assert.match(msg, /\[REDACTED\]/);

  const longMsg = sanitizeErrorMessage(new Error("x".repeat(600)));
  assert.ok(longMsg);
  assert.equal(longMsg.length, 500);
  assert.ok(longMsg.endsWith("…"));
});
