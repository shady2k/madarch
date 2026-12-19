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
function product(prefix: string) {
  const source = { name: `${prefix}.source` };
  const output = { name: `${prefix}.output` };
  let active = 0;
  let cleaned = 0;
  const listeners = new Set<() => void>();
  const provider = (version: number, setup?: Plugin["setup"]): Plugin => ({
    manifest: { id: "provider", requires: [], provides: [source.name] },
    setup(ctx) {
      ctx.provide(source, version);
      ctx.effect(() => {
        active++;
        return () => {
          active--;
          cleaned++;
        };
      });
      return setup?.(ctx);
    },
  });
  const consumer: Plugin = {
    manifest: { id: "consumer", requires: [source.name], provides: [output.name] },
    setup(ctx) {
      ctx.provide(output, ctx.get<number>(source));
      ctx.effect(() => {
        const listener = () => {};
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      });
    },
  };
  return { provider, consumer, output, counts: () => ({ active, cleaned }), subscriptions: () => listeners.size };
}
function requests(kernel: ReturnType<typeof createKernel>, output: { name: string }) {
  const sent: number[] = [];
  const seen = new Map<number, number>();
  const completed: number[] = [];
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
async function exercise(prefix: string): Promise<void> {
  const p = product(prefix);
  const kernel = createKernel({ plugins: [p.provider(0), p.consumer] });
  const { request, verify } = requests(kernel, p.output);
  await kernel.start();
  for (let version = 1; version <= 25; version++) {
    const oldEntered = deferred();
    const oldRelease = deferred();
    const candidateEntered = deferred();
    const candidateRelease = deferred();
    const old = request(version * 3, async (value) => {
      oldEntered.resolve();
      await oldRelease.promise;
      return value;
    });
    await oldEntered.promise;
    const replacement = kernel.replace(
      p.provider(version, async () => {
        candidateEntered.resolve();
        await candidateRelease.promise;
      }),
    );
    await candidateEntered.promise;
    assert.equal(await request(version * 3 + 1, (value) => value), version - 1);
    candidateRelease.resolve();
    oldRelease.resolve();
    assert.equal(await old, version - 1);
    await replacement;
    assert.equal(await request(version * 3 + 2, (value) => value), version);
    assert.deepEqual(p.counts(), { active: 1, cleaned: version });
    assert.equal(p.subscriptions(), 1);
  }
  verify();
  await kernel.stop();
  assert.deepEqual(p.counts(), { active: 0, cleaned: 26 });
  assert.equal(p.subscriptions(), 0);
}
void test("25 replacements preserve requests for two products", async () => {
  await exercise("first");
  await exercise("second");
});
void test("failed candidate is cleaned while old generation serves", async () => {
  const p = product("failure");
  const kernel = createKernel({ plugins: [p.provider(1), p.consumer] });
  await kernel.start();
  const entered = deferred();
  const release = deferred();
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
  assert.equal(await kernel.use<number, number>(p.output, (value) => value), 1);
  release.resolve();
  assert.equal(subscriptions.size, 1);
  await assert.rejects(next, /broken/);
  assert.equal(subscriptions.size, 0);
  assert.deepEqual(p.counts(), { active: 1, cleaned: 1 });
  assert.equal(await kernel.use<number, number>(p.output, (value) => value), 1);
  await kernel.stop();
  assert.deepEqual(p.counts(), { active: 0, cleaned: 2 });
});
void test("stop prevents a candidate from being published", async () => {
  const p = product("stop");
  const kernel = createKernel({ plugins: [p.provider(1), p.consumer] });
  await kernel.start();
  const entered = deferred();
  const release = deferred();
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
