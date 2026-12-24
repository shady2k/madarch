import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import { Lifecycle } from "../packages/kernel/src/lifecycle.ts";

const source = { name: "source", version: "1.0.0" };
const token = { name: "output", version: "1.0.0" };
function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function provider(version: number, setup?: Plugin["setup"]): Plugin {
  return {
    manifest: { version: "0.1.0", id: "provider", requires: [], provides: [{ name: "source", version: "1.0.0" }] },
    setup: (ctx) => {
      ctx.provide(source, version);
      return setup?.(ctx);
    },
  };
}
function consumer(required = false): Plugin {
  return {
    manifest: {
      version: "0.1.0",
      id: "consumer",
      requires: required ? [source] : [],
      optional: required ? [] : [source],
      provides: [{ name: "output", version: "1.0.0" }],
    },
    setup(ctx) {
      ctx.provide(token, ctx.get<number>(source));
    },
  };
}
const grants = {
  provider: {
    read: [
      { name: "output", version: "1.0.0" },
      { name: "missing", version: "1.0.0" },
    ],
    provide: [{ name: "source", version: "1.0.0" }],
  },
  consumer: { read: [{ name: "source", version: "1.0.0" }], provide: [{ name: "output", version: "1.0.0" }] },
};
void test("concurrent replacements are serialized", async () => {
  const kernel = createKernel({ plugins: [provider(1), consumer()], grants });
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
  assert.equal(await kernel.use<number, number>(source, (value) => value), 3);
  await kernel.stop();
});
void test("unchanged migration plans do not rerun apply", async () => {
  let applied = 0;
  const migration = {
    id: "first",
    checksum: "sha-first",
    apply() {
      applied++;
    },
  };
  const first = provider(1);
  first.migrations = [migration];
  const kernel = createKernel({ plugins: [first, consumer()], grants });
  await kernel.start();
  const second = provider(2);
  second.migrations = [migration];
  await kernel.replace(second);
  assert.equal(applied, 1);
  assert.equal(await kernel.use<number, number>(source, (value) => value), 2);
  await kernel.stop();
});
void test("cycles and unavailable dependencies cannot publish candidates", async () => {
  const kernel = createKernel({ plugins: [provider(1), consumer()], grants });
  await kernel.start();
  const cycle = provider(2);
  cycle.manifest.requires = [{ name: "output", version: "1.0.0" }];
  await assert.rejects(kernel.replace(cycle), /cycle/);
  const missing = provider(2);
  missing.manifest.requires = [{ name: "missing", version: "1.0.0" }];
  await assert.rejects(kernel.replace(missing), /Candidate is not ready/);
  assert.equal(await kernel.use<number, number>(source, (value) => value), 1);
  await kernel.stop();
});
function countedProvider(clean: () => void): Plugin {
  return provider(1, (ctx) => {
    ctx.effect(() => clean);
  });
}
function publication(): { promise: Promise<void>; restore: () => void } {
  const signal = deferred();
  const ready = Object.getOwnPropertyDescriptor(Lifecycle.prototype, "ready");
  if (!ready) throw new Error("Missing ready method");
  const original = ready.value as (this: Lifecycle) => boolean;
  Lifecycle.prototype.ready = function () {
    const result = original.call(this);
    if (result && this.get<number>(source) === 2) queueMicrotask(signal.resolve);
    return result;
  };
  return {
    promise: signal.promise,
    restore: () => {
      Object.defineProperty(Lifecycle.prototype, "ready", ready);
    },
  };
}
void test("replacement drains a pinned request while publishing the new generation", async () => {
  let cleaned = 0;
  const kernel = createKernel({
    grants,
    plugins: [
      countedProvider(() => {
        cleaned++;
      }),
      consumer(),
    ],
  });
  await kernel.start();
  const entered = deferred();
  const release = deferred();
  const published = publication();
  const old = kernel.use<number, number>(source, async (value) => {
    entered.resolve();
    await release.promise;
    return value;
  });
  await entered.promise;
  let finished = false;
  const replacement = kernel.replace(provider(2)).then(() => {
    finished = true;
  });
  await published.promise;
  published.restore();
  assert.equal(await kernel.use<number, number>(source, (value) => value), 2);
  assert.equal(cleaned, 0);
  assert.equal(finished, false);
  release.resolve();
  assert.equal(await old, 1);
  await replacement;
  assert.equal(cleaned, 1);
  assert.equal(finished, true);
  assert.equal(await kernel.use<number, number>(source, (value) => value), 2);
  await kernel.stop();
});
void test("stop during startup skips remaining setup and migrations", async () => {
  const [entered, release] = [deferred(), deferred()];
  let setup = 0,
    applied = 0,
    cleaned = 0;
  const first = provider(1, async (ctx) => {
    ctx.effect(() => () => {
      cleaned++;
    });
    entered.resolve();
    await release.promise;
  });
  const second = consumer(true);
  second.migrations = [
    {
      id: "one",
      checksum: "sha-one",
      apply: () => {
        applied++;
      },
    },
  ];
  second.setup = () => {
    setup++;
  };
  const kernel = createKernel({ plugins: [first, second], grants });
  const starting = kernel.start();
  await entered.promise;
  const stopping = kernel.stop();
  release.resolve();
  await Promise.all([starting, stopping]);
  assert.deepEqual({ setup, applied, cleaned }, { setup: 0, applied: 0, cleaned: 1 });
});
void test("stop during candidate startup does not rerun the optional consumer and cleans effects", async () => {
  const [entered, release] = [deferred(), deferred()];
  let setups = 0,
    cleaned = 0;
  const second = consumer();
  second.setup = (ctx) => {
    setups++;
    ctx.provide(token, ctx.get<number>(source));
  };
  const kernel = createKernel({ plugins: [provider(1), second], grants });
  await kernel.start();
  const replacing = kernel.replace(
    provider(2, async (ctx) => {
      ctx.effect(() => () => {
        cleaned++;
      });
      entered.resolve();
      await release.promise;
    }),
  );
  await entered.promise;
  const stopping = kernel.stop();
  release.resolve();
  await assert.rejects(replacing, /Candidate is not ready/);
  await stopping;
  assert.equal(setups, 1);
  assert.equal(cleaned, 1);
});
void test("incompatible migration rejects before candidate setup", async () => {
  let setup = 0;
  const kernel = createKernel({ plugins: [provider(1), consumer()], grants });
  await kernel.start();
  const next = provider(2, () => {
    setup++;
  });
  next.migrations = [
    {
      id: "new",
      checksum: "sha-new",
      apply() {
        throw new Error("must not apply");
      },
    },
  ];
  await assert.rejects(kernel.replace(next), /Incompatible/);
  assert.equal(setup, 0);
  assert.equal(await kernel.use<number, number>(source, (value) => value), 1);
  await kernel.stop();
});
