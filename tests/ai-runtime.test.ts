import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AiError,
  aiFor,
  aiProvider,
  aiStore,
  type Ai,
  type AiPolicy,
  type AiProvider,
  type AiTurnResult,
} from "../packages/contracts/ai/src/index.ts";
import { operations } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import { createAiPlatform } from "../plugins/platform/ai/src/index.ts";
import { createMemoryAiStorage } from "../plugins/storage/ai/src/index.ts";
import { makeK, makeMdFixture } from "./fill-agent-fixture.ts";

function makeMutableHost(perms: readonly string[] = ["ai.use"], workspaceId = "ws-1") {
  let state = { principal: { id: "alice" }, workspaceId, revision: "1", permissions: perms, signal: new AbortController().signal };
  const listeners = new Set<() => void>();
  return {
    current: () => state,
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    update(patch: Partial<typeof state>) {
      state = { ...state, ...patch };
      for (const fn of listeners) fn();
    },
  };
}

function driverPlugin(id: string, turn: (maxTotalTokens: number, signal: AbortSignal) => Promise<AiTurnResult>): Plugin {
  const token = aiProvider(id);
  const provider: AiProvider = {
    driverId: id,
    open: () => Promise.resolve({ turn: (_in, o, sig) => turn(o.maxTotalTokens, sig), close: () => Promise.resolve() }),
  };
  return { manifest: { id: `ai.${id}`, requires: [], provides: [token.name] }, setup: (ctx) => ctx.provide(token, provider) };
}

function standaloneAiKernel(
  host: ReturnType<typeof makeMutableHost>,
  policies: readonly AiPolicy[],
  turn: (maxTotalTokens: number, signal: AbortSignal) => Promise<AiTurnResult>,
) {
  const tokA = aiFor("consumer-a");
  const drv = aiProvider("mock");
  return createKernel({
    plugins: [
      createMemoryAiStorage(policies),
      driverPlugin("mock", turn),
      createAiPlatform({ host, consumers: ["consumer-a"], driverIds: ["mock"] }),
    ],
    grants: {
      "ai-storage-memory": { read: [], provide: [aiStore.name] },
      "ai.mock": { read: [], provide: [drv.name] },
      "platform.ai": { read: [aiStore.name, drv.name], provide: [tokA.name] },
    },
  });
}

const BUDGET = { maxTurns: 4, maxTokens: 100, timeoutMs: 2000 };

async function runColdAndForeign(host: ReturnType<typeof makeMutableHost>): Promise<void> {
  const cold = standaloneAiKernel(host, [], () => Promise.reject(new Error("must not call")));
  await cold.start();
  try {
    await cold.use(aiFor("consumer-a"), async (ai) => {
      await assert.rejects(
        () => ai.open({ requestId: "r-cold", instructions: "hi", tools: [], budget: BUDGET }, new AbortController().signal),
        (err: unknown) => err instanceof AiError && err.code === "ai_disabled",
      );
    });
    await assert.rejects(() => cold.use(aiFor("consumer-b"), () => Promise.resolve()));
  } finally {
    await cold.stop();
  }
}

void test("AI works without graph, stays disabled on cold start, and rejects foreign token", async () => {
  const host = makeMutableHost();
  await runColdAndForeign(host);
  const active = standaloneAiKernel(
    host,
    [{ workspaceId: "ws-1", enabled: true, profileId: "p1", driverId: "mock" }],
    () => Promise.resolve({ output: { kind: "text", text: "ok" }, usage: { kind: "reported", totalTokens: 7 } }),
  );
  await active.start();
  try {
    const out = await active.use(aiFor("consumer-a"), async (ai) => {
      const s = await ai.open({ requestId: "r-ok", instructions: "hi", tools: [], budget: BUDGET }, new AbortController().signal);
      try {
        return await s.turn({ kind: "text", text: "ping" }, new AbortController().signal);
      } finally {
        await s.close();
      }
    });
    assert.deepEqual(out, { output: { kind: "text", text: "ok" }, usage: { kind: "reported", totalTokens: 7 } });
  } finally {
    await active.stop();
  }
});

async function assertParallelSpend(ai: Ai, release: () => void): Promise<void> {
  const s1 = await ai.open({ requestId: "shared-req", instructions: "i", tools: [], budget: BUDGET }, new AbortController().signal);
  const s2 = await ai.open({ requestId: "shared-req", instructions: "i", tools: [], budget: BUDGET }, new AbortController().signal);
  const p1 = s1.turn({ kind: "text", text: "1" }, new AbortController().signal);
  const p2 = s2.turn({ kind: "text", text: "2" }, new AbortController().signal);
  release();
  const settled = await Promise.allSettled([p1, p2]);
  assert.equal(settled.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(settled.filter((r) => r.status === "rejected").length, 1);
  await s1.close();
  await s2.close();
}

async function assertUnknownAndRevoke(ai: Ai, host: ReturnType<typeof makeMutableHost>, setMode: (m: "unknown" | "revoke") => void): Promise<void> {
  setMode("unknown");
  const su = await ai.open({ requestId: "u-req", instructions: "i", tools: [], budget: BUDGET }, new AbortController().signal);
  await su.turn({ kind: "text", text: "1" }, new AbortController().signal);
  await assert.rejects(
    () => su.turn({ kind: "text", text: "2" }, new AbortController().signal),
    (err: unknown) => err instanceof AiError && err.code === "budget_exceeded",
  );
  await su.close();
  setMode("revoke");
  const sr = await ai.open({ requestId: "rev-req", instructions: "i", tools: [], budget: BUDGET }, new AbortController().signal);
  const pending = sr.turn({ kind: "text", text: "1" }, new AbortController().signal);
  host.update({ permissions: [] });
  await assert.rejects(() => pending);
  await sr.close();
}

void test("parallel spend is bounded, unknown usage holds reserve, and revocation aborts mid-turn", async () => {
  const host = makeMutableHost();
  const policy: AiPolicy = { workspaceId: "ws-1", enabled: true, profileId: "p1", driverId: "mock" };
  let release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  let mode: "parallel" | "unknown" | "revoke" = "parallel";
  const k = standaloneAiKernel(host, [policy], async (_max, sig) => {
    if (mode === "parallel") {
      await gate;
      return { output: { kind: "text", text: "p" }, usage: { kind: "reported", totalTokens: 60 } };
    }
    if (mode === "unknown") return { output: { kind: "text", text: "u" }, usage: { kind: "unknown" } };
    return await new Promise<AiTurnResult>((_, reject) => {
      sig.addEventListener("abort", () => reject(new AiError("cancelled", "aborted", { kind: "reported", totalTokens: 3 })));
    });
  });
  await k.start();
  try {
    await k.use(aiFor("consumer-a"), async (ai) => {
      await assertParallelSpend(ai, release);
      await assertUnknownAndRevoke(ai, host, (m) => {
        mode = m;
      });
    });
  } finally {
    await k.stop();
  }
});

void test("default fill.run spends 0 AI tokens and agent prompt enforces contentLanguage", async () => {
  const fx = makeMdFixture();
  let aiCalls = 0;
  let instructions = "";
  const k = makeK(({ open }) => {
    aiCalls++;
    instructions = open.instructions;
    return Promise.resolve({ output: { kind: "text", text: "not-valid-json" }, usage: { kind: "reported", totalTokens: 15 } });
  });
  await k.start();
  try {
    await k.use(operations, async (ops) => {
      const def = (await ops.invoke("fill.run", { source: { kind: "git-repo", path: fx.dir } })) as {
        value: { status: string; producers: { producerId: string }[] };
      };
      assert.equal(def.value.status, "completed");
      assert.equal(aiCalls, 0);
      assert.ok(def.value.producers.every((p) => p.producerId !== "agent"));
      const ag = (await ops.invoke("fill.run", {
        source: { kind: "git-repo", path: fx.dir },
        producers: ["agent"],
        contentLanguage: "ru",
        budget: { maxTurns: 2, maxTokens: 20 },
      })) as { value: { status: string; problems: { message: string }[] } };
      assert.equal(aiCalls, 1);
      assert.equal(ag.value.status, "partial");
      assert.ok(ag.value.problems.some((p) => p.message.includes("Invalid agent turn")));
      assert.ok(!instructions.includes("Use the language of its sources"));
      assert.ok(instructions.includes('"ru"') && instructions.includes("strictly verbatim"));
    });
  } finally {
    await k.stop();
    fx.cleanup();
  }
});

void test("cancelled fill.run skips late writes after producer returns", async () => {
  const fx = makeMdFixture();
  const ac = new AbortController();
  const k = makeK(() => {
    ac.abort(new Error("user cancelled"));
    return Promise.resolve({ output: { kind: "text", text: '{"status":"complete","proposals":[]}' }, usage: { kind: "reported", totalTokens: 5 } });
  });
  await k.start();
  try {
    await k.use(operations, async (ops) => {
      const rep = (await ops.invoke(
        "fill.run",
        { source: { kind: "git-repo", path: fx.dir }, producers: ["agent"], budget: { maxTurns: 2, maxTokens: 50 } },
        ac.signal,
      )) as { value: { status: string; nodesWritten: number } };
      assert.equal(rep.value.status, "cancelled");
      assert.equal(rep.value.nodesWritten, 0);
    });
  } finally {
    await k.stop();
    fx.cleanup();
  }
});
