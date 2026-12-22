import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { createDispatcher, createUsageTracker, redactValue } from "../packages/ai-run-support/src/index.ts";
import { aiProvider, type AiProvider, type AiRunEvent } from "../packages/contracts/ai/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createAcpProvider } from "../plugins/ai/acp/src/index.ts";
import type { AcpChildProcess, AcpProcessSpawner } from "../plugins/ai/acp/src/process.ts";
import { createMockAcpSpawner } from "./ai-acp-fixture.ts";

class ErrorChild extends EventEmitter implements AcpChildProcess {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  constructor(private readonly err: NodeJS.ErrnoException) {
    super();
    queueMicrotask(() => {
      this.emit("error", this.err);
    });
  }
  kill() {
    return false;
  }
}
const openInput = {
  runId: "r-hard",
  automationId: "auto-hard",
  goal: "Check goal",
  context: {},
  tools: [],
  principal: {
    runId: "r-hard",
    workspaceId: "ws",
    automationId: "auto-hard",
    principalId: "u",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    allowedOperations: [],
    writeOperations: [],
  },
};
const withAcp = async (spawn: AcpProcessSpawner, profileId: string, fn: (p: AiProvider) => Promise<void>) => {
  const tok = aiProvider("acp");
  const k = createKernel({
    plugins: [
      createAcpProvider({
        profiles: [{ id: profileId, command: "mock-acp", graceMs: 40, termMs: 40, killMs: 40 }],
        spawn,
      }),
    ],
    grants: { "ai.acp": { read: [], provide: [tok.name] } },
  });
  await k.start();
  try {
    await k.use(tok, (p) => fn(p));
  } finally {
    await k.stop();
  }
};
const slowCancelBehavior =
  (started: ReturnType<typeof Promise.withResolvers<undefined>>) =>
  async ({ signal, notify }: Parameters<Parameters<typeof createMockAcpSpawner>[0]>[0]) => {
    await notify({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "working" } });
    started.resolve(undefined);
    await new Promise<void>((r) => {
      signal.addEventListener(
        "abort",
        () => {
          r();
        },
        { once: true },
      );
    });
    return { stopReason: "cancelled" };
  };
void test("ACP spawn ENOENT settles as provider_unavailable without crashing or hanging reapChild", async () => {
  const err = Object.assign(new Error("spawn missing ENOENT"), { code: "ENOENT" });
  await withAcp(
    () => new ErrorChild(err),
    "p-missing",
    async (provider) => {
      const sess = await provider.open({ ...openInput, profileId: "p-missing" }, new AbortController().signal);
      const res = await sess.run({ onEvent: () => undefined }, new AbortController().signal);
      assert.deepEqual([res.outcome, res.reason], ["failed", "provider_unavailable"]);
      await sess.close();
    },
  );
});
void test("ACP cancel sends session/cancel before stdin.end() even with slow tool work", async () => {
  let [cancelSeen, endedAtCancel] = [false, true];
  const started = Promise.withResolvers<undefined>();
  const mock = createMockAcpSpawner(slowCancelBehavior(started));
  const spawn: AcpProcessSpawner = (cmd, args, opts) => {
    const child = mock.spawn(cmd, args, opts);
    const stdin = child.stdin as PassThrough;
    stdin.on("data", (chunk: Buffer) => {
      if (chunk.toString("utf8").includes("session/cancel")) {
        cancelSeen = true;
        endedAtCancel = stdin.writableEnded;
      }
    });
    return child;
  };
  await withAcp(spawn, "p-slow", async (provider) => {
    const sess = await provider.open(
      { ...openInput, profileId: "p-slow", tools: [{ name: "slow.read", description: "slow", mode: "read" }] },
      new AbortController().signal,
    );
    const ac = new AbortController();
    const runP = sess.run({ onEvent: () => undefined }, ac.signal);
    await started.promise;
    ac.abort();
    const res = await runP;
    await sess.close();
    assert.deepEqual([cancelSeen, endedAtCancel, res.outcome], [true, false, "cancelled"]);
  });
});
void test("observer terminal failure/timeout waits bounded time and skips post-terminal progress", async () => {
  const seen: string[] = [];
  const disp = createDispatcher(
    "r1",
    {
      onEvent(ev: AiRunEvent) {
        seen.push(ev.kind);
        if (ev.kind === "completed") return new Promise<void>(() => undefined);
        return undefined;
      },
    },
    false,
    () => undefined,
    { maxQueue: 8, timeoutMs: 40 },
  );
  disp.emit({ kind: "message", text: "hi" });
  const t0 = Date.now();
  const res = await disp.emitTerminal("completed");
  assert.ok(Date.now() - t0 >= 30);
  disp.emit({ kind: "message", text: "late" });
  assert.deepEqual([res.outcome, res.reason], ["failed", "observer_error"]);
  assert.equal(seen.filter((k) => k === "message").length, 1);
});
void test("usage tracker rejects delta<->cumulative switch, reset, and non-echo replay without double counting", () => {
  const dc = createUsageTracker();
  assert.equal(dc.record({ scope: "run", sequence: 1, source: "acp", mode: "delta", totalTokens: 5 }), true);
  assert.equal(dc.record({ scope: "run", sequence: 2, source: "acp", mode: "cumulative", totalTokens: 5 }), false);
  assert.deepEqual([dc.snapshot().status, dc.snapshot().totalTokens, dc.snapshot().invalidUpdates], ["partial", 5, 1]);
  const cd = createUsageTracker();
  cd.record({ scope: "run", sequence: 1, source: "acp", mode: "cumulative", totalTokens: 5 });
  cd.record({ scope: "run", sequence: 2, source: "acp", mode: "delta", totalTokens: 5 });
  assert.deepEqual([cd.snapshot().status, cd.snapshot().totalTokens, cd.snapshot().invalidUpdates], ["partial", 5, 1]);
  const rst = createUsageTracker();
  rst.record({ scope: "run", sequence: 1, source: "acp", mode: "cumulative", totalTokens: 5 });
  rst.record({ scope: "run", sequence: 2, source: "acp", mode: "cumulative", totalTokens: 2 });
  assert.deepEqual(
    [rst.snapshot().status, rst.snapshot().totalTokens, rst.snapshot().invalidUpdates],
    ["partial", 5, 1],
  );
  const rep = createUsageTracker();
  const s = { scope: "run" as const, sequence: 1, source: "acp", mode: "delta" as const, totalTokens: 5 };
  assert.equal(rep.record(s), true);
  assert.equal(rep.record(s, false), false);
  assert.deepEqual([rep.snapshot().status, rep.snapshot().totalTokens], ["partial", 5]);
  const echo = createUsageTracker();
  assert.equal(echo.record(s), true);
  assert.equal(echo.record(s, true), true);
  assert.deepEqual([echo.snapshot().status, echo.snapshot().totalTokens], ["complete", 5]);
});
const makeSecretSample = (jwt: string) => ({
  goal: "Use Basic dXNlcjpwYXNz and token=mysecretval123",
  context: {
    initialMessage: JSON.stringify({
      gh: "ghp_12345678901234567890",
      slack: "xoxb-1234567890-abcdef",
      aws: "AKIAIOSFODNN7EXAMPLE",
      jwt,
      raw: '{"apiKey":"k-super-secret"}',
      token: "bare-secret",
      totalTokens: 42,
      inputTokens: 10,
      outputTokens: 32,
      maxTokens: 100,
      protectedTokens: 5,
    }),
  },
});
void test("redactValue scrubs nested JSON initialMessage, goal, bare token, and auth formats while keeping token metrics", () => {
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijk123";
  const red = redactValue(makeSecretSample(jwt)) as { goal: string; context: { initialMessage: string } };
  const out = JSON.stringify(red);
  for (const leaked of [
    "dXNlcjpwYXNz",
    "mysecretval123",
    "ghp_",
    "xoxb-",
    "AKIAIOSFODNN7EXAMPLE",
    jwt,
    "k-super-secret",
    "bare-secret",
  ])
    assert.equal(out.includes(leaked), false, `leaked ${leaked}: ${out}`);
  const parsed = JSON.parse(red.context.initialMessage) as Record<string, unknown>;
  assert.deepEqual(
    [parsed.totalTokens, parsed.inputTokens, parsed.outputTokens, parsed.maxTokens, parsed.protectedTokens],
    [42, 10, 32, 100, 5],
  );
});
