import assert from "node:assert/strict";
import { graph, type Graph, type Scope } from "../packages/contracts/graph/src/index.ts";
import type { createKernel } from "../packages/kernel/src/bootstrap.ts";

type GraphKernelFactory = () => ReturnType<typeof createKernel>;

const NO_ABORT = () => new AbortController().signal;
const scopeOf = (graphId: string): Scope => ({ graphId, subject: "alice", revision: "1" });
const support = (id: string, fact: unknown, validFrom = "2026-01-01T00:00:00Z") => ({
  kind: "support",
  value: { id, fact, validFrom },
});

async function withGraph(factory: GraphKernelFactory, fn: (svc: Graph) => Promise<void>): Promise<void> {
  const kernel = factory();
  await kernel.start();
  try {
    await kernel.use(graph, fn);
  } finally {
    await kernel.stop();
  }
}

export async function verifyGraphStorageContract(factory: GraphKernelFactory, tag: string): Promise<void> {
  const stamp = `${tag}_${String(Date.now())}_${crypto.randomUUID().slice(0, 8)}`;
  const [g1, g2] = [scopeOf(`swap_a_${stamp}`), scopeOf(`swap_b_${stamp}`)];
  await withGraph(factory, async (svc) => {
    const first = [support("j1", { z: 1, nested: { b: 2, a: 3 } })];
    const reordered = [
      {
        kind: "support",
        value: { validFrom: "2026-01-01T00:00:00Z", fact: { nested: { a: 3, b: 2 }, z: 1 }, id: "j1" },
      },
    ];
    assert.deepEqual(await svc.apply(g1, "req-1", first, NO_ABORT()), { outcome: "committed" });
    assert.deepEqual(await svc.apply(g1, "req-1", reordered, NO_ABORT()), { outcome: "committed" });
    await assert.rejects(
      svc.apply(g1, "req-1", [support("j1", { z: 2 })], NO_ABORT()),
      (err: unknown) => err instanceof Error && (err as { outcome?: unknown }).outcome === "rolled_back",
    );
    assert.deepEqual(await svc.apply(g2, "req-1", [support("j1", { other: true })], NO_ABORT()), {
      outcome: "committed",
    });
    const rev = [{ kind: "revoke", value: { id: "j1", revokedAt: "2026-02-01T00:00:00Z" } }];
    assert.deepEqual(await svc.apply(g1, "req-rev", rev, NO_ABORT()), { outcome: "committed" });
    assert.equal((await svc.read(g1, { asOf: "2026-01-15T00:00:00Z" }, NO_ABORT())).items.length, 1);
    assert.equal((await svc.read(g1, { asOf: "2026-03-01T00:00:00Z" }, NO_ABORT())).items.length, 0);
    assert.equal((await svc.read(g2, { asOf: "2026-03-01T00:00:00Z" }, NO_ABORT())).items.length, 1);
    await assert.rejects(
      svc.apply(g1, "req-bad", [support("j2", "ok"), support("j1", "dup")], NO_ABORT()),
      (err: unknown) => err instanceof Error && (err as { outcome?: unknown }).outcome === "rolled_back",
    );
    assert.equal((await svc.read(g1, { asOf: "2026-01-15T00:00:00Z" }, NO_ABORT())).items.length, 1);
    assert.deepEqual(await svc.apply(g1, "req-aborted", [support("j3", "no")], AbortSignal.abort()), {
      outcome: "rolled_back",
    });
    const concurrent = await Promise.all(
      [1, 2, 3, 4].map((n) => svc.apply(g1, `conc-${String(n)}`, [support(`c${String(n)}`, n)], NO_ABORT())),
    );
    for (const out of concurrent) assert.deepEqual(out, { outcome: "committed" });
    assert.equal((await svc.read(g1, { asOf: "2026-06-01T00:00:00Z" }, NO_ABORT())).items.length, 4);
  });
}
