import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import {
  operationReceipts,
  type OperationReceipt,
  type ReceiptSink,
} from "../packages/contracts/operation-receipt/src/index.ts";
import {
  defineOperation,
  operations,
  OperationDiagnosticError,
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
  safeErrorCode,
  sanitizeErrorMessage,
} from "../packages/operation-scope/src/index.ts";
import {
  evidenceBatchSchema,
  writeSchema,
} from "../plugins/data/graph-operations/src/graph-operations.operation-schemas.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { emptySchema } from "../plugins/platform/workspace/src/workspace.operation-schemas.ts";

type JsonValue = z.infer<ReturnType<typeof z.json>>;
type PolicyInput = Readonly<Record<string, JsonValue>>;

const policyRead = defineOperation<PolicyInput, { ok: boolean; token: string }>("pol.read", (raw) =>
  z.object({ ok: z.boolean(), token: z.string() }).strict().parse(raw),
);
const policyWrite = defineOperation<PolicyInput, { outcome: "committed"; value: { ok: number } }>("pol.write", (raw) =>
  z
    .object({ outcome: z.literal("committed"), value: z.object({ ok: z.number() }).strict() })
    .strict()
    .parse(raw),
);
const policyFail = { name: "pol.fail" };
const policyMissing = defineOperation<PolicyInput, never>("pol.missing", (raw) => z.never().parse(raw));
const renderError = defineOperation<PolicyInput, never>("err.render", (raw) => z.never().parse(raw));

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
          name: policyRead.name,
          description: "read",
          locales: { en: { title: "Policy read" }, ru: { title: "Чтение политики" } },
          permission: "pol.read",
          mode: "read",
          inputSchema: emptySchema,
          optionalInput: true as const,
          handler: readWithResponse,
        },
        {
          name: policyWrite.name,
          description: "write",
          locales: { en: { title: "Policy write" }, ru: { title: "Запись политики" } },
          permission: "pol.write",
          mode: "write",
          inputSchema: emptySchema,
          optionalInput: true,
          handler: () => (onWrite(), abortAfter?.abort(), Promise.resolve({ outcome: "committed", value: { ok: 1 } })),
        },
        {
          name: policyFail.name,
          description: "fail",
          locales: { en: { title: "Policy fail" }, ru: { title: "Ошибка политики" } },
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
const scInvoke = (
  k: ReturnType<typeof makeKernel>,
  auth: RuleAuthority,
  op: { readonly name: string },
  inp: PolicyInput,
  sig?: AbortSignal,
) =>
  k.use(scopedOperations, (sc) =>
    sc.invoke(auth, ["pol.read", "pol.write"], op.name, inp, sig ?? new AbortController().signal, () => undefined),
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
    assert.deepEqual(await k.use(operations, (o) => policyWrite.call(o, {})), {
      outcome: "committed",
      value: { ok: 1 },
    });
    assert.deepEqual(await scInvoke(k, makeAuth("r-read"), policyRead, {}), {
      ok: true,
      token: "private-response-token",
    });
    assert.equal(writes, 1);
    await assert.rejects(() => scInvoke(k, makeAuth("r-write"), policyWrite, {}), /Receipt sink required/);
    assert.equal(writes, 1);
  } finally {
    await k.stop();
  }
});

void test("audit failure and post-commit abort preserve committed outcome, never retry, and never log receipt contents", async () => {
  let [writes, seenSigAborted] = [0, true];
  const ac = new AbortController();
  type LogEntry = Parameters<Parameters<ReturnType<typeof makeKernel>["observability"]["logs"]["subscribe"]>[0]>[0];
  const logs: LogEntry[] = [];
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
    const res = await scInvoke(k, makeAuth("r-abort-ok"), policyWrite, { secret: "top-secret-val" }, ac.signal);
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
      scInvoke(k, makeAuth("r-fail"), policyFail, { password: "pw1", token: "tok1", maxTokens: 50 }),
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

void test("audit projects safe args for both graph.write envelopes", () => {
  const input = { statement: "Show a receipt.", token: "hidden" };
  const safe = { statement: input.statement };
  const entry = { type: "requirement", action: "create", input };
  const key = "write-audit";
  assert.deepEqual(safeArgsFrom(writeSchema, undefined, { key, writes: [entry] }), {
    key,
    writes: [{ ...entry, input: safe }],
  });
  const grounding = { kind: "quote-ref", id: "quote-1" };
  const create = { type: entry.type, input, grounding };
  assert.deepEqual(safeArgsFrom(writeSchema, undefined, { key, create }), {
    key,
    create: { ...create, input: safe },
  });
  assert.equal(safeArgsFrom(writeSchema, undefined, { key, create, writes: [entry] }), null);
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
      await assert.rejects(() => policyRead.call(o, {}, AbortSignal.abort()), /Aborted/);
      await assert.rejects(() => policyRead.call(o, { invalid: true }), PublicOperationError);
      await assert.rejects(() => policyMissing.call(o, {}), /Operation not found/);
      await policyRead.call(o, {});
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
  const cyclic: { name: string; self?: object } = { name: "root" };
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
      Object.assign(new OperationDiagnosticError("render_label_overflow"), {
        message: "Private diagram title unprefixed-secret-value token=super-secret-value /home/dev/.ssh/id_rsa",
      }),
    );
  const op = {
    name: renderError.name,
    description: "render",
    locales: { en: { title: "Render error test" }, ru: { title: "Тест ошибки рендера" } },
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
    await assert.rejects(() => k.use(operations, (o) => renderError.call(o, {})), /Operation failed/);
    const [receipt] = seen;
    assert.ok(receipt);
    assert.equal(receipt.outcome, "failed");
    assert.ok(receipt.response);
    assert.equal(receipt.response.kind, "internal");
    assert.equal(receipt.response.code, "render_failed");
    assert.equal(receipt.response.message, "Component label does not fit inside its box");
    assert.doesNotMatch(receipt.response.message ?? "", /Private diagram|unprefixed-secret|super-secret-value|id_rsa/);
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

const SECRET_CORPUS: readonly { label: string; input: string; forbidden: readonly string[]; expected: RegExp }[] = [
  {
    label: "bearer",
    input: "auth failed: Bearer eyJhbGciOiJIUzI1NiJ9",
    forbidden: ["eyJhbGciOiJIUzI1NiJ9"],
    expected: /\[REDACTED\]/,
  },
  { label: "basic", input: "header Basic dXNlcjpzZWNyZXQ=", forbidden: ["dXNlcjpzZWNyZXQ="], expected: /\[REDACTED\]/ },
  {
    label: "jwt",
    input: "bad jwt eyJabcdefghij.eyJklmnopqrst.uvwxyz012345",
    forbidden: ["eyJabcdefghij", "uvwxyz012345"],
    expected: /\[REDACTED\]/,
  },
  {
    label: "openai-key",
    input: "provider rejected sk-1234567890abcdef",
    forbidden: ["sk-1234567890abcdef"],
    expected: /\[REDACTED\]/,
  },
  {
    label: "ghp",
    input: "git failed with ghp_1234567890abcdef1234",
    forbidden: ["ghp_1234567890abcdef1234"],
    expected: /\[REDACTED\]/,
  },
  {
    label: "github-pat",
    input: "git failed with github_pat_11ABCDEF0123456789_xyz",
    forbidden: ["github_pat_11ABCDEF0123456789_xyz"],
    expected: /\[REDACTED\]/,
  },
  {
    label: "slack",
    input: "hook xoxb-1234567890-abcdef",
    forbidden: ["xoxb-1234567890-abcdef"],
    expected: /\[REDACTED\]/,
  },
  {
    label: "aws-key",
    input: "sts rejected AKIAIOSFODNN7EXAMPLE",
    forbidden: ["AKIAIOSFODNN7EXAMPLE"],
    expected: /\[REDACTED\]/,
  },
  {
    label: "url-pg",
    input: "connect postgres://admin:pgSecret99@db.internal:5432/app",
    forbidden: ["pgSecret99"],
    expected: /postgres:\/\/admin:\[REDACTED\]@db\.internal/,
  },
  {
    label: "url-https",
    input: "fetch https://bot:urlSecret42@api.example.com/v1",
    forbidden: ["urlSecret42"],
    expected: /https:\/\/bot:\[REDACTED\]@api\.example\.com/,
  },
  {
    label: "kv-password",
    input: "login failed password=hunter2pass",
    forbidden: ["hunter2pass"],
    expected: /\[REDACTED\]/,
  },
  {
    label: "kv-client-secret",
    input: 'oauth client_secret="s3cr3tVal"',
    forbidden: ["s3cr3tVal"],
    expected: /\[REDACTED\]/,
  },
  {
    label: "kv-access-token",
    input: "refresh access_token=tok987654",
    forbidden: ["tok987654"],
    expected: /\[REDACTED\]/,
  },
  {
    label: "pem-key",
    input: "bad key -----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQ\n-----END RSA PRIVATE KEY-----",
    forbidden: ["MIIEowIBAAKCAQ"],
    expected: /\[REDACTED_KEY\]/,
  },
  {
    label: "ssh-path",
    input: "read /home/dev/.ssh/id_rsa failed",
    forbidden: ["id_rsa", ".ssh"],
    expected: /\[REDACTED_PATH\]/,
  },
  {
    label: "aws-win-path",
    input: "read C:\\Users\\dev\\.aws\\credentials failed",
    forbidden: ["credentials", ".aws"],
    expected: /\[REDACTED_PATH\]/,
  },
  {
    label: "openbao-path",
    input: "read /opt/openbao/token failed",
    forbidden: ["openbao"],
    expected: /\[REDACTED_PATH\]/,
  },
  {
    label: "vault-path",
    input: "read /etc/vault/root.key failed",
    forbidden: ["vault", "root.key"],
    expected: /\[REDACTED_PATH\]/,
  },
  {
    label: "env-path",
    input: "load /srv/app/.env.production failed",
    forbidden: [".env.production"],
    expected: /\[REDACTED_PATH\]/,
  },
  {
    label: "auth-json",
    input: "read /home/u/auth.json failed",
    forbidden: ["auth.json"],
    expected: /\[REDACTED_PATH\]/,
  },
  {
    label: "credentials-json",
    input: "read /home/u/credentials.json failed",
    forbidden: ["credentials.json"],
    expected: /\[REDACTED_PATH\]/,
  },
  {
    label: "gnupg-path",
    input: "read /home/u/.gnupg/secring failed",
    forbidden: [".gnupg", "secring"],
    expected: /\[REDACTED_PATH\]/,
  },
  {
    label: "kube-path",
    input: "read /home/u/.kube/config failed",
    forbidden: [".kube"],
    expected: /\[REDACTED_PATH\]/,
  },
  { label: "npmrc-path", input: "read /home/u/.npmrc failed", forbidden: [".npmrc"], expected: /\[REDACTED_PATH\]/ },
  { label: "netrc-path", input: "read /home/u/.netrc failed", forbidden: [".netrc"], expected: /\[REDACTED_PATH\]/ },
  {
    label: "git-creds-path",
    input: "read /home/u/.git-credentials failed",
    forbidden: [".git-credentials"],
    expected: /\[REDACTED_PATH\]/,
  },
  {
    label: "pem-path",
    input: "read /etc/ssl/server.pem failed",
    forbidden: ["server.pem"],
    expected: /\[REDACTED_PATH\]/,
  },
  { label: "p12-path", input: "read /tmp/cert.p12 failed", forbidden: ["cert.p12"], expected: /\[REDACTED_PATH\]/ },
  { label: "pfx-path", input: "read /tmp/cert.pfx failed", forbidden: ["cert.pfx"], expected: /\[REDACTED_PATH\]/ },
];

type FailureCase = {
  label: string;
  mode: "read" | "write";
  thrown: Error | string;
  expectedCode?: string | undefined;
  expectedOutcome: string;
};

const FAILURE_CASES: readonly (FailureCase & { readonly trusted?: boolean })[] = [
  { label: "plain-error", mode: "read", thrown: new Error("Boom line 1\n\tline 2"), expectedOutcome: "failed" },
  {
    label: "untrusted-pg-uri",
    mode: "read",
    thrown: new Error("postgresql://demo:dummy-password@localhost/db"),
    expectedOutcome: "failed",
  },
  {
    label: "untrusted-token-code",
    mode: "read",
    thrown: Object.assign(new Error("gh auth failed"), { code: "ghp_1234567890abcdef1234" }),
    expectedOutcome: "failed",
  },
  {
    label: "untrusted-arbitrary-code",
    mode: "read",
    thrown: Object.assign(new Error("Render failed"), { code: "E_RENDER" }),
    expectedOutcome: "failed",
  },
  {
    label: "unsafe-code-stripped",
    mode: "read",
    thrown: Object.assign(new Error("Bad code"), { code: "BAD/CODE WITH SPACE" }),
    expectedOutcome: "failed",
  },
  { label: "string-throw", mode: "read", thrown: "raw string error secret=topsecret", expectedOutcome: "failed" },
  {
    label: "write-untrusted-failure",
    mode: "write",
    thrown: Object.assign(new Error("Write failed token=xyz987"), { code: "E_WRITE" }),
    expectedOutcome: "rolled_back",
  },
  {
    label: "trusted-diagnostic-read",
    mode: "read",
    trusted: true,
    thrown: Object.assign(new OperationDiagnosticError("render_label_overflow"), {
      message: "Private diagram title unprefixed-secret-read",
    }),
    expectedCode: "render_failed",
    expectedOutcome: "failed",
  },
  {
    label: "trusted-diagnostic-write",
    mode: "write",
    trusted: true,
    thrown: Object.assign(new OperationDiagnosticError("render_timeout"), {
      message: "Render timed out token=xyz987 unprefixed-secret-write",
    }),
    expectedCode: "render_timeout",
    expectedOutcome: "rolled_back",
  },
  {
    label: "forged-diagnostic-id",
    mode: "read",
    thrown: new OperationDiagnosticError("not_in_closed_set" as never),
    expectedOutcome: "failed",
  },
  {
    label: "prototype-diagnostic-id",
    mode: "read",
    thrown: new OperationDiagnosticError("__proto__" as never),
    expectedOutcome: "failed",
  },
  {
    label: "syntax-error-dependency-read",
    mode: "read",
    thrown: new SyntaxError('Unexpected token in upstream JSON near "topsecret"'),
    expectedOutcome: "failed",
  },
  {
    label: "syntax-error-dependency-write",
    mode: "write",
    thrown: new SyntaxError('Unexpected token in upstream JSON near "dummy-password"'),
    expectedOutcome: "rolled_back",
  },
];

function makeFailureKernel(c: FailureCase, seen: OperationReceipt[]) {
  const host = makeHost();
  const tok: ServiceToken<OperationProvider> = { name: `pol.cls.${c.label}`, version: "1.0.0" };
  const failure = defineOperation<PolicyInput, never>(`cls.${c.label}`, (raw) => z.never().parse(raw));
  const op = {
    name: failure.name,
    description: c.label,
    locales: { en: { title: `Classify ${c.label}` }, ru: { title: `Классификация ${c.label}` } },
    permission: "pol.read",
    mode: c.mode,
    inputSchema: emptySchema,
    optionalInput: true as const,
    handler: async () => {
      await Promise.resolve();
      // Provider failures can carry arbitrary rejection reasons, including strings.
      const failure = Promise.withResolvers<never>();
      failure.reject(c.thrown);
      return failure.promise;
    },
  };
  const plugin: Plugin = {
    manifest: { version: "0.1.0", id: `pol-cls-${c.label}`, requires: [], provides: [tok] },
    setup: (ctx) => void ctx.provide(tok, { owner: "pol", prefix: "cls", operations: [op] }),
  };
  const kernel = createKernel({
    plugins: [
      plugin,
      createOperations({
        host,
        validator: testValidator,
        providers: [{ token: tok, owner: "pol", prefix: "cls" }],
        onReceipt: { append: (r) => void seen.push(r) },
      }),
    ],
    grants: {
      [`pol-cls-${c.label}`]: { read: [], provide: [tok] },
      operations: { read: [tok], provide: [operations] },
    },
  });
  return { kernel, failure };
}

void test("safeErrorCode accepts only allowlisted operation and diagnostic codes", () => {
  const valid = [
    "validation",
    "access_denied",
    "internal",
    "render_failed",
    "render_output_missing",
    "render_unavailable",
    "render_timeout",
    "preview_source_rejected",
  ];
  for (const code of valid) assert.equal(safeErrorCode({ code }), code);
  const invalid = [
    null,
    undefined,
    "render_failed",
    {},
    { code: "" },
    { code: "invalid_syntax" },
    { code: "ghp_1234567890abcdef1234" },
    { code: "github_pat_11ABCDEF0123456789_xyz" },
    { code: "sk-1234567890abcdef" },
    { code: "E_RENDER" },
    { code: "ERR.TIMEOUT-1" },
    { code: "1ERR" },
    { code: ".hidden" },
    { code: "ERR WITH SPACE" },
    { code: "ERR/PATH" },
    { code: "ERR\nINJECT" },
    { code: "ERR;DROP" },
    { code: "A" + "x".repeat(64) },
    { code: 42 },
  ];
  for (const input of invalid) assert.equal(safeErrorCode(input), undefined);
});

void test("sanitizeErrorMessage redacts entire secret and secret-path corpus", () => {
  for (const c of SECRET_CORPUS) {
    const out = sanitizeErrorMessage(new Error(c.input));
    assert.ok(out, `case ${c.label}: expected non-empty sanitized output`);
    assert.match(out, c.expected, `case ${c.label}: expected redaction marker in ${out}`);
    for (const secret of c.forbidden) {
      assert.equal(out.includes(secret), false, `case ${c.label}: leaked ${secret} in ${out}`);
    }
  }
  assert.equal(sanitizeErrorMessage("   \n\t  "), undefined);
  assert.equal(sanitizeErrorMessage(""), undefined);
  assert.equal(sanitizeErrorMessage({ not: "an error" }), undefined);
  assert.equal(sanitizeErrorMessage("boom", 0), undefined);
  assert.equal(sanitizeErrorMessage("a\u0000b\u001bc\nd"), "abc d");
  assert.equal(sanitizeErrorMessage("direct string failure token=abc123"), "direct string failure token=[REDACTED]");
});

void test("internal failure class preserves sanitized receipt message and safe code across throw shapes", async () => {
  for (const c of FAILURE_CASES) {
    const seen: OperationReceipt[] = [];
    const { kernel: k, failure } = makeFailureKernel(c, seen);
    await k.start();
    try {
      await assert.rejects(() => k.use(operations, (o) => failure.call(o, {})), /Operation failed/);
      const [receipt] = seen;
      assert.ok(receipt, `case ${c.label}: missing receipt`);
      assert.equal(receipt.outcome, c.expectedOutcome, `case ${c.label}: wrong outcome`);
      const response = receipt.response;
      assert.ok(response, `case ${c.label}: missing response`);
      assert.equal(response.kind, "internal", `case ${c.label}: wrong kind`);
      assert.equal(response.code, c.expectedCode, `case ${c.label}: wrong code`);
      if (c.trusted) {
        const msg = response.message ?? "";
        assert.ok(msg.length > 0, `case ${c.label}: empty receipt message`);
        assert.equal(/[\r\n]/.test(msg), false, `case ${c.label}: message must be single-line`);
        assert.doesNotMatch(msg, /topsecret|xyz987|dummy-password|ghp_/, `case ${c.label}: leaked secret`);
      } else {
        assert.equal(response.code, undefined, `case ${c.label}: untrusted error must not record code`);
        assert.equal(response.message, undefined, `case ${c.label}: untrusted error must not record message`);
      }
    } finally {
      await k.stop();
    }
  }
});
