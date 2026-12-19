import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";

const token = { name: "output" };
function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function provider(version: number, setup?: Plugin["setup"]): Plugin {
  return {
    manifest: { id: "provider", requires: [], provides: ["source"] },
    setup: (ctx) => {
      ctx.provide({ name: "source" }, version);
      return setup?.(ctx);
    },
  };
}
function consumer(): Plugin {
  return {
    manifest: { id: "consumer", requires: ["source"], provides: ["output"] },
    setup(ctx) {
      ctx.provide(token, ctx.get<number>({ name: "source" }));
    },
  };
}
void test("concurrent replacements are serialized", async () => {
  const kernel = createKernel({ plugins: [provider(1), consumer()] });
  await kernel.start();
  const entered = deferred();
  const release = deferred();
  let secondStarted = false;
  const first = kernel.replace(
    provider(2, async () => {
      entered.resolve();
      await release.promise;
    }),
  );
  await entered.promise;
  const second = kernel.replace(
    provider(3, () => {
      secondStarted = true;
    }),
  );
  assert.equal(secondStarted, false);
  release.resolve();
  await Promise.all([first, second]);
  assert.equal(secondStarted, true);
  assert.equal(await kernel.use<number, number>(token, (value) => value), 3);
  await kernel.stop();
});
void test("unchanged migration plans do not rerun apply", async () => {
  let applied = 0;
  const migration = {
    id: "first",
    apply() {
      applied++;
    },
  };
  const first = provider(1);
  first.migrations = [migration];
  const kernel = createKernel({ plugins: [first, consumer()] });
  await kernel.start();
  const second = provider(2);
  second.migrations = [migration];
  await kernel.replace(second);
  assert.equal(applied, 1);
  assert.equal(await kernel.use<number, number>(token, (value) => value), 2);
  await kernel.stop();
});
void test("cycles and unavailable dependencies cannot publish candidates", async () => {
  const kernel = createKernel({ plugins: [provider(1), consumer()] });
  await kernel.start();
  const cycle = provider(2);
  cycle.manifest.requires = ["output"];
  await assert.rejects(kernel.replace(cycle), /cycle/);
  const missing = provider(2);
  missing.manifest.requires = ["missing"];
  await assert.rejects(kernel.replace(missing), /Candidate is not ready/);
  assert.equal(await kernel.use<number, number>(token, (value) => value), 1);
  await kernel.stop();
});
void test("replacement drains a pinned request while publishing the new generation", async () => {
  const kernel = createKernel({ plugins: [provider(1), consumer()] });
  await kernel.start();
  const entered = deferred();
  const release = deferred();
  const old = kernel.use<number, number>(token, async (value) => {
    entered.resolve();
    await release.promise;
    return value;
  });
  await entered.promise;
  const replacement = kernel.replace(provider(2));
  let current = 1;
  for (let turn = 0; turn < 100 && current === 1; turn++) {
    current = await kernel.use<number, number>(token, (value) => value);
  }
  assert.equal(current, 2);
  release.resolve();
  assert.equal(await old, 1);
  await replacement;
  assert.equal(await kernel.use<number, number>(token, (value) => value), 2);
  await kernel.stop();
});
void test("incompatible migration rejects before candidate setup", async () => {
  let setup = 0;
  const kernel = createKernel({ plugins: [provider(1), consumer()] });
  await kernel.start();
  const next = provider(2, () => {
    setup++;
  });
  next.migrations = [
    {
      id: "new",
      apply() {
        throw new Error("must not apply");
      },
    },
  ];
  await assert.rejects(kernel.replace(next), /Incompatible/);
  assert.equal(setup, 0);
  assert.equal(await kernel.use<number, number>(token, (value) => value), 1);
  await kernel.stop();
});
