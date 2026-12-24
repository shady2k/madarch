import assert from "node:assert/strict";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { test } from "node:test";
import { fill, type FillProducer } from "../packages/contracts/fill/src/index.ts";
import { graph, graphStorage, type GraphStorage, GRAPH_EVENTS } from "../packages/contracts/graph/src/index.ts";
import { operationRegistry, operations } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createEntityRepository, entityRepository, repositoryKind } from "../plugins/entity/repository/src/index.ts";
import { createFill } from "../plugins/platform/fill/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";

const SCOPE = { graphId: "g-part", subject: "alice", revision: "1" };
const ev = (p: string) => ({
  source: "repo-x",
  path: p,
  lineStart: 1,
  lineEnd: 1,
  commitSha: "abc123",
  digest: "deadbeef",
  verifiedAt: "2026-12-20T00:00:00.000Z",
});
const twoProducer = (bad: boolean): FillProducer => ({
  id: "two",
  name: "Two",
  mode: "deterministic",
  coverage: "full",
  produces: [repositoryKind],
  run: () =>
    Promise.resolve({
      producerId: "two",
      commitSha: "abc123",
      intents: [
        {
          intent: "entity",
          ref: "r1",
          entityKind: repositoryKind,
          fields: { name: "one" },
          evidence: ev("one"),
          validFrom: "2026-12-20T00:00:00.000Z",
        },
        {
          intent: "entity",
          ref: "r2",
          entityKind: repositoryKind,
          fields: bad ? { bad: true } : { name: "two" },
          evidence: ev("two"),
          validFrom: "2026-12-20T00:00:00.000Z",
        },
      ],
    }),
});
function spyStore(onTx?: (n: number) => void): Plugin {
  let n = 0;
  const inner = createMemoryGraphStorage();
  return {
    manifest: inner.manifest,
    setup(ctx) {
      const cap = Object.create(ctx) as typeof ctx;
      cap.provide = ((t: unknown, s: GraphStorage) => {
        ctx.provide(t as typeof graphStorage, {
          transaction: async (sc, sg, w) => {
            const r = await s.transaction(sc, sg, w);
            n += 1;
            onTx?.(n);
            return r;
          },
          read: s.read.bind(s),
          getByIds: (sc, ids, sg) => (s.getByIds ? s.getByIds(sc, ids, sg) : s.read(sc, sg)),
        });
      }) as typeof ctx.provide;
      return inner.setup(cap);
    },
  };
}
function makeEnv(bad: boolean, onTx?: (n: number) => void) {
  const host = {
    current: () => ({
      principal: { id: "alice" },
      workspaceId: SCOPE.graphId,
      revision: "1",
      permissions: ["fill.read", "fill.write", "repository.read", "repository.write"],
      opaque: undefined,
      signal: new AbortController().signal,
    }),
    subscribe: () => () => {},
  };
  const now = () => "2026-12-20T00:00:00.000Z";
  return createKernel({
    plugins: [
      spyStore(onTx),
      createGraph(),
      createEntityRepository({
        resolveScope: (c) => ({ graphId: c.workspaceId, subject: c.principal.id, revision: c.revision }),
        now,
      }),
      createOperations({
        validator: createContractValidator(),
        host,
        providers: [{ token: entityRepository, owner: "repository", prefix: "repository" }],
        allowRegistration: true,
      }),
      createFill({ producers: [twoProducer(bad)], now }),
    ],
    grants: {
      "graph-storage-memory": { read: [], provide: [graphStorage] },
      "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
      "system.entity.repository": { read: [graph], provide: [entityRepository] },
      "platform.fill": { read: [operations, operationRegistry], provide: [{ name: "fill", version: "1.0.0" }] },
      operations: { read: [entityRepository], provide: [operations, operationRegistry] },
    },
  });
}
void test("finding #5: cancel after committed write preserves partial counts and outcome", async () => {
  const ac = new AbortController();
  const k = makeEnv(false, (n) => {
    if (n === 1) ac.abort(new Error("stop"));
  });
  await k.start();
  try {
    const r = await k.use(fill, (s) =>
      s.run(
        { scope: SCOPE, source: { kind: "directory", path: "." }, producers: ["two"], requestId: "c-1" },
        ac.signal,
      ),
    );
    assert.deepEqual([r.outcome, r.status, r.nodesWritten], ["committed", "partial", 1]);
  } finally {
    await k.stop();
  }
});
void test("finding #5: error after committed write preserves partial counts and error", async () => {
  const k = makeEnv(true);
  await k.start();
  try {
    const r = await k.use(fill, (s) =>
      s.run(
        { scope: SCOPE, source: { kind: "directory", path: "." }, producers: ["two"], requestId: "e-1" },
        new AbortController().signal,
      ),
    );
    assert.deepEqual([r.outcome, r.status, r.nodesWritten], ["committed", "partial", 1]);
    assert.ok(r.producers[0]?.error);
  } finally {
    await k.stop();
  }
});
