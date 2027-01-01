import type { KernelValue } from "../packages/kernel/src/observability.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";

type DynamicSvc = { run(): string; fail(): never; label: string };
const dynTok: ServiceToken<DynamicSvc> = { name: "dyn", version: "1.0.0" };

void test("wrapped service tracks replaced methods and preserves object transparency", async () => {
  const impl: DynamicSvc = {
    label: "initial",
    run: () => "v1",
    fail: () => {
      throw Object.assign(new Error("connect postgres://u:secretpass@db/app"), { code: "ECONNREFUSED" });
    },
  };
  const plugin: Plugin = {
    manifest: { version: "0.1.0", id: "dyn", requires: [], provides: [dynTok] },
    setup(ctx) {
      ctx.provide(dynTok, impl);
    },
  };
  const kernel = createKernel({ plugins: [plugin], grants: { dyn: { provide: [dynTok] } } });
  await kernel.start();
  assert.equal(await kernel.use(dynTok, (s) => s.run()), "v1");
  impl.run = () => "v2";
  assert.equal(await kernel.use(dynTok, (s) => s.run()), "v2");
  assert.equal(await kernel.use(dynTok, (s) => "run" in s && Object.keys(s).includes("label")), true);
  await assert.rejects(
    kernel.use(dynTok, (s) => s.fail()),
    /secretpass/,
  );
  const ends = kernel.observability.records().filter((r) => r.message === "span.end" && r.fields.span === "dyn.fail");
  assert.equal(ends.length, 1);
  const end = ends[0];
  assert.ok(end);
  assert.equal(end.fields.errorType, "Error");
  assert.equal(end.fields.errorCode, "ECONNREFUSED");
  assert.equal(JSON.stringify(end).includes("secretpass"), false);
  const runSpans = kernel.observability
    .records()
    .filter((r) => r.message === "span.end" && r.fields.span === "dyn.run");
  assert.equal(runSpans.length, 2);
  await kernel.stop();
});

void test("observability isolates journal and subscribers from nested record mutation", () => {
  const kernel = createKernel();
  const seen: Array<{ message: string; fields: Readonly<Record<string, KernelValue>> }> = [];
  kernel.observability.logs.subscribe((entry) => {
    entry.message = "tampered";
    const fields = entry.fields as { nested: { tag: string }; items: string[]; when: Date };
    fields.nested.tag = "mutated";
    fields.items.push("extra");
    fields.when.setTime(0);
  });
  kernel.observability.logs.subscribe((entry) => {
    seen.push(entry);
  });
  const when = new Date("2026-12-19T00:00:00.000Z");
  kernel.observability.emit("evt", { nested: { tag: "orig" }, items: ["a"], when });
  when.setTime(1);
  assert.equal(seen.length, 1);
  const rec = seen[0];
  assert.ok(rec);
  assert.equal(rec.message, "evt");
  assert.deepEqual(rec.fields, {
    nested: { tag: "orig" },
    items: ["a"],
    when: new Date("2026-12-19T00:00:00.000Z"),
  });
  const firstRead = kernel.observability.records();
  assert.ok(firstRead[0]);
  const firstFields = firstRead[0].fields as { nested: { tag: string }; items: string[] };
  firstFields.nested.tag = "reader-mutated";
  firstFields.items.push("reader-extra");
  const secondRead = kernel.observability.records();
  assert.ok(secondRead[0]);
  assert.deepEqual(secondRead[0].fields, {
    nested: { tag: "orig" },
    items: ["a"],
    when: new Date("2026-12-19T00:00:00.000Z"),
  });
});

void test("frozen service traces calls via own property descriptor", async () => {
  const frozen = Object.freeze({ run: () => "frozen-ok", label: "const" });
  const tok: ServiceToken<typeof frozen> = { name: "frozen", version: "1.0.0" };
  const plugin: Plugin = {
    manifest: { version: "0.1.0", id: "frz", requires: [], provides: [tok] },
    setup(ctx) {
      ctx.provide(tok, frozen);
    },
  };
  const kernel = createKernel({ plugins: [plugin], grants: { frz: { provide: [tok] } } });
  await kernel.start();
  const result = await kernel.use(tok, (svc) => {
    assert.equal(Object.isFrozen(svc), true);
    const desc = Object.getOwnPropertyDescriptor(svc, "run");
    assert.ok(desc && typeof desc.value === "function");
    assert.equal(desc.value, svc.run);
    return (desc.value as () => string)();
  });
  assert.equal(result, "frozen-ok");
  const ends = kernel.observability.records().filter((r) => r.message === "span.end" && r.fields.span === "frozen.run");
  assert.equal(ends.length, 1);
  assert.equal(ends[0]?.fields.status, "ok");
  await kernel.stop();
});

function makeHostileError(): Error {
  const err = new Error("original-failure");
  Object.defineProperty(err, "name", {
    get() {
      throw new Error("name-getter-boom");
    },
  });
  Object.defineProperty(err, "code", {
    get() {
      throw new Error("code-getter-boom");
    },
  });
  return err;
}

void test("error with throwing getters preserves original exception and emits span.end", async () => {
  const syncErr = makeHostileError();
  const asyncErr = makeHostileError();
  type HostileSvc = { syncFail(): never; asyncFail(): Promise<never> };
  const tok: ServiceToken<HostileSvc> = { name: "hostile", version: "1.0.0" };
  const plugin: Plugin = {
    manifest: { version: "0.1.0", id: "hst", requires: [], provides: [tok] },
    setup(ctx) {
      ctx.provide(tok, {
        syncFail: () => {
          throw syncErr;
        },
        asyncFail: () => Promise.reject(asyncErr),
      });
    },
  };
  const kernel = createKernel({ plugins: [plugin], grants: { hst: { provide: [tok] } } });
  await kernel.start();
  await assert.rejects(
    kernel.use(tok, (s) => s.syncFail()),
    (caught) => caught === syncErr,
  );
  await assert.rejects(
    kernel.use(tok, (s) => s.asyncFail()),
    (caught) => caught === asyncErr,
  );
  const ends = kernel.observability
    .records()
    .filter((r) => r.message === "span.end" && String(r.fields.span).startsWith("hostile."));
  assert.equal(ends.length, 2);
  for (const end of ends) {
    assert.equal(end.fields.status, "error");
    assert.equal(end.fields.errorType, "Error");
    assert.equal("errorCode" in end.fields, false);
  }
  await kernel.stop();
});
