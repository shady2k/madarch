import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function product(prefix: string, offset = 0) {
  const source = { name: `${prefix}.source`, version: "1.0.0" };
  let active = 0,
    cleaned = 0;
  const listeners = new Set<() => void>();
  const provider = (version: number, setup: Plugin["setup"] = () => {}): Plugin => ({
    manifest: { version: "0.1.0", id: "provider", requires: [], provides: [source] },
    setup(ctx) {
      ctx.provide(source, offset + version);
      ctx.effect(() => {
        active++;
        return () => {
          active--;
          cleaned++;
        };
      });
      return setup(ctx);
    },
  });
  const consumer: Plugin = {
    manifest: { version: "0.1.0", id: "consumer", requires: [], optional: [source], provides: [] },
    setup(ctx) {
      ctx.effect(() => {
        const listener = () => {};
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      });
    },
  };
  return {
    provider,
    consumer,
    source,
    counts: () => ({ active, cleaned }),
    subscriptions: () => listeners.size,
  };
}
function requests(kernel: ReturnType<typeof createKernel>, output: { name: string; version: string }) {
  const sent: number[] = [],
    completed: number[] = [];
  const seen = new Map<number, number>();
  const request = async (id: number, operation: (value: number) => number | Promise<number>): Promise<number> => {
    sent.push(id);
    const result = await kernel.use<number, number>(output, (value) => {
      seen.set(id, (seen.get(id) ?? 0) + 1);
      return operation(value);
    });
    completed.push(id);
    return result;
  };
  const verify = (): void => {
    assert.equal(new Set(sent).size, 75);
    assert.deepEqual(
      completed.sort((a, b) => a - b),
      sent.sort((a, b) => a - b),
    );
    assert.equal(seen.size, sent.length);
    assert.ok([...seen.values()].every((count) => count === 1));
  };
  return { request, verify };
}
const grantsOf = (source: ReturnType<typeof product>["source"]) => ({
  provider: { provide: [source] },
  consumer: { read: [source] },
});
function session(prefix: string, offset: number) {
  const p = product(prefix, offset);
  const kernel = createKernel({ plugins: [p.provider(0), p.consumer], grants: grantsOf(p.source) });
  const { request, verify } = requests(kernel, p.source);
  return { p, kernel, request, verify, value: (version: number) => offset + version };
}
async function holdRound(s: ReturnType<typeof session>, version: number) {
  const [oldEntered, oldRelease] = [deferred(), deferred()];
  const [candidateEntered, candidateRelease] = [deferred(), deferred()];
  const old = s.request(version * 3, async (value) => {
    oldEntered.resolve();
    await oldRelease.promise;
    return value;
  });
  await oldEntered.promise;
  const replacement = s.kernel.replace(
    s.p.provider(version, async () => {
      candidateEntered.resolve();
      await candidateRelease.promise;
    }),
  );
  await candidateEntered.promise;
  return {
    old,
    replacement,
    release: () => {
      candidateRelease.resolve();
      oldRelease.resolve();
    },
  };
}
async function finishRound(
  s: ReturnType<typeof session>,
  round: Awaited<ReturnType<typeof holdRound>>,
  version: number,
): Promise<void> {
  round.release();
  assert.equal(await round.old, s.value(version - 1));
  await round.replacement;
  assert.equal(await s.request(version * 3 + 2, (value) => value), s.value(version));
  assert.deepEqual(s.p.counts(), { active: 1, cleaned: version });
  assert.equal(s.p.subscriptions(), 1);
}
async function exercisePair(): Promise<void> {
  const [a, b] = [session("first", 0), session("second", 1000)];
  await Promise.all([a.kernel.start(), b.kernel.start()]);
  await assert.rejects(
    a.kernel.use<number, number>(b.p.source, (v) => v),
    /Missing service: second\.source/,
  );
  await assert.rejects(
    b.kernel.use<number, number>(a.p.source, (v) => v),
    /Missing service: first\.source/,
  );
  for (let version = 1; version <= 25; version++) {
    const [roundA, roundB] = await Promise.all([holdRound(a, version), holdRound(b, version)]);
    assert.equal(await a.request(version * 3 + 1, (v) => v), a.value(version - 1));
    await finishRound(a, roundA, version);
    assert.equal(await b.request(version * 3 + 1, (v) => v), b.value(version - 1));
    assert.equal(b.p.counts().cleaned, version - 1);
    assert.equal(b.p.subscriptions(), 1);
    await finishRound(b, roundB, version);
    assert.deepEqual(a.p.counts(), { active: 1, cleaned: version });
  }
  a.verify();
  b.verify();
  await a.kernel.stop();
  assert.deepEqual(a.p.counts(), { active: 0, cleaned: 26 });
  assert.equal(a.p.subscriptions(), 0);
  assert.equal(await b.kernel.use<number, number>(b.p.source, (v) => v), b.value(25));
  assert.deepEqual(b.p.counts(), { active: 1, cleaned: 25 });
  assert.equal(b.p.subscriptions(), 1);
  await b.kernel.stop();
  assert.deepEqual(b.p.counts(), { active: 0, cleaned: 26 });
  assert.equal(b.p.subscriptions(), 0);
}
void test("25 replacements preserve requests for two products", async () => {
  await exercisePair();
});
function verifyFailedCandidate(kernel: ReturnType<typeof createKernel>): void {
  const journal = kernel.observability.records();
  const transitions = journal.filter(
    ({ message, fields }) => message === "plugin.status" && fields.plugin === "provider",
  );
  assert.deepEqual(
    transitions.map(({ fields }) => fields.state),
    ["loading", "active", "loading", "unloading", "failed", "unloading", "disposed"],
  );
  assert.ok(kernel.plugins().every(({ state, errors }) => state === "active" && errors === undefined));
}
void test("failed candidate is cleaned while old generation serves", async () => {
  const p = product("failure");
  const kernel = createKernel({ plugins: [p.provider(1), p.consumer], grants: grantsOf(p.source) });
  await kernel.start();
  const [entered, release] = [deferred(), deferred()];
  const subscriptions = new Set<() => void>();
  const next = kernel.replace(
    p.provider(2, async (ctx) => {
      ctx.effect(() => {
        const listener = () => {};
        subscriptions.add(listener);
        return () => {
          subscriptions.delete(listener);
        };
      });
      entered.resolve();
      await release.promise;
      throw new Error("broken");
    }),
  );
  await entered.promise;
  assert.deepEqual(
    kernel.plugins().map(({ state }) => state),
    ["active", "active"],
  );
  assert.equal(await kernel.use<number, number>(p.source, (value) => value), 1);
  release.resolve();
  assert.equal(subscriptions.size, 1);
  await assert.rejects(next, /broken/);
  assert.equal(subscriptions.size, 0);
  verifyFailedCandidate(kernel);
  assert.deepEqual(p.counts(), { active: 1, cleaned: 1 });
  assert.equal(await kernel.use<number, number>(p.source, (value) => value), 1);
  await kernel.stop();
  assert.deepEqual(p.counts(), { active: 0, cleaned: 2 });
});
void test("stop prevents a candidate from being published", async () => {
  const p = product("stop");
  const kernel = createKernel({ plugins: [p.provider(1), p.consumer], grants: grantsOf(p.source) });
  await kernel.start();
  const [entered, release] = [deferred(), deferred()];
  const next = kernel.replace(
    p.provider(2, async () => {
      entered.resolve();
      await release.promise;
    }),
  );
  await entered.promise;
  const stop = kernel.stop();
  release.resolve();
  await assert.rejects(next, /Candidate is not ready/);
  await stop;
  assert.deepEqual(p.counts(), { active: 0, cleaned: 2 });
});
