import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { FillProducer } from "../packages/contracts/fill/src/index.ts";
import { operations } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createFill, fillOperations } from "../plugins/platform/fill/src/index.ts";
import { createFillDbSchema, fillDbSchema } from "../plugins/fill/db-schema/src/index.ts";
import { createFillRepo, fillRepo } from "../plugins/fill/repo/src/index.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { graph, graphStorage } from "../packages/contracts/graph/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";

interface ItemRow {
  readonly kind: "node" | "edge";
  readonly value: Record<string, unknown>;
}
interface RunEnvelope {
  readonly outcome: string;
  readonly value: {
    readonly status: string;
    readonly producers: ReadonlyArray<{ readonly producerId: string; readonly status: string }>;
  };
}

const BROKEN: FillProducer = {
  id: "broken",
  name: "Broken",
  mode: "deterministic",
  coverage: "full",
  produces: ["note"],
  run: () => Promise.reject(new Error("boom")),
};

function makeKernel() {
  const access = {
    principal: { id: "alice" },
    workspaceId: "g-iso",
    revision: "1",
    permissions: ["graph.read", "fill.read", "fill.write"],
    opaque: undefined,
    signal: new AbortController().signal,
  };
  const host = { current: () => access, subscribe: () => () => {} };
  return createKernel({
    plugins: [
      createMemoryGraphStorage(),
      createGraph(),
      createFillRepo(),
      createFillDbSchema(),
      createFill({ producerTokens: [fillRepo, fillDbSchema], producers: [BROKEN] }),
      createOperations({ host, providers: [{ token: fillOperations, owner: "fill", prefix: "fill" }] }),
    ],
    grants: {
      "graph-storage-memory": { read: [], provide: [graphStorage.name] },
      "system.graph": { read: [graphStorage.name], provide: [graph.name] },
      "fill.repo": { read: [], provide: [fillRepo.name] },
      "fill.db-schema": { read: [], provide: [fillDbSchema.name] },
      "platform.fill": {
        read: ["graph.v1", fillRepo.name, fillDbSchema.name],
        provide: ["fill.v1", fillOperations.name],
      },
      operations: { read: [fillOperations.name], provide: ["operations.v1"] },
    },
  });
}

const strField = (obj: Record<string, unknown>, key: string): string => (typeof obj[key] === "string" ? obj[key] : "");

async function readItems(kernel: ReturnType<typeof createKernel>): Promise<ItemRow[]> {
  return kernel.use(graph, async (svc) => {
    const page = await svc.read(
      { graphId: "g-iso", subject: "alice", revision: "1" },
      { includeJustifications: true },
      new AbortController().signal,
    );
    return (page.items as readonly { readonly fact: unknown }[]).map((row) => row.fact as ItemRow);
  });
}

void test("fill.run isolates disabled/failing producers, handles abort, and extracts real madarch tables", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-fill-iso-"));
  fs.writeFileSync(path.join(dir, "index.ts"), "export const answer = 42;\n", "utf8");
  const kernel = makeKernel();
  await kernel.start();
  try {
    const res = (await kernel.use(operations, (ops) =>
      ops.invoke("fill.run", { source: { kind: "directory", path: dir } }),
    )) as RunEnvelope;
    assert.equal(res.value.status, "partial");
    assert.equal(res.value.producers.find((p) => p.producerId === "broken")?.status, "failed");
    assert.equal(res.value.producers.find((p) => p.producerId === "repo")?.status, "completed");
    const real = (await kernel.use(operations, (ops) =>
      ops.invoke("fill.run", {
        source: { kind: "git-repo", path: path.resolve("."), include: ["plugins/storage/graph"] },
        producers: ["repo", "db-schema"],
      }),
    )) as RunEnvelope;
    assert.equal(real.outcome, "committed");
    const tables = (await readItems(kernel)).filter((i) => i.kind === "node" && i.value.entityType === "table");
    const names = new Set(tables.map((t) => strField(t.value, "name")));
    assert.ok(names.has("madarch_graph_justifications") && names.has("madarch_graph_receipts"));
    const ac = new AbortController();
    ac.abort(new Error("cancel"));
    await assert.rejects(() =>
      kernel.use(operations, (ops) => ops.invoke("fill.run", { source: { kind: "directory", path: dir } }, ac.signal)),
    );
  } finally {
    await kernel.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
