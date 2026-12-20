import assert from "node:assert/strict";
import { test } from "node:test";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { operations, operationRegistry, type OperationProvider } from "../packages/contracts/operations/src/index.ts";
import { gitSource } from "../packages/contracts/source/src/index.ts";
import { createGitSource } from "../plugins/source/git/src/index.ts";
import { createSourceExcerpt } from "../plugins/platform/source-excerpt/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createTestHost } from "./dev-workspace-graph.ts";

const path = "packages/kernel/src/composition.ts";
const request = { path, commitSha: "ccc39c917", statementId: "statement-fixture", sourceId: "file-fixture" };
const describe = (prefix: string, value: unknown): OperationProvider => ({
  owner: prefix,
  prefix,
  operations: [
    {
      name: `${prefix}.get`,
      description: "Fixture",
      permission: `${prefix}.read`,
      mode: "read",
      inputSchema: { parse: (v) => v },
      handler: () => Promise.resolve(value),
    },
  ],
});
async function start() {
  const host = createTestHost("fixture", "excerpt", ["file.read", "statement.read"]);
  let fileEnabled = true;
  const k = createKernel({
    plugins: [
      createGitSource(process.cwd()),
      createSourceExcerpt(),
      createOperations({
        host,
        providers: [],
        allowRegistration: true,
        providerAvailability: () => (owner) => owner !== "file" || fileEnabled,
      }),
    ],
    grants: {
      [gitSource.name]: { read: [], provide: [gitSource.name] },
      operations: { read: [], provide: [operations.name, operationRegistry.name] },
      "source-excerpt": { read: [gitSource.name, operations.name, operationRegistry.name], provide: [] },
    },
  });
  await k.start();
  await registerFixtures(k);
  return {
    k,
    read: (input: unknown) => k.use(operations, (ops) => ops.invoke("source.excerpt", input)),
    deny: () => {
      fileEnabled = false;
    },
  };
}
async function registerFixtures(k: ReturnType<typeof createKernel>) {
  await k.use(operationRegistry, (reg) => {
    reg.register(describe("file", { entity: { path } }), { owner: "file", prefix: "file" });
    reg.register(
      describe("statement", {
        outgoing: [request.commitSha, "ffffffff"].map((commitSha) => ({
          relationType: "grounded-in",
          toId: request.sourceId,
          evidence: { path, commitSha },
        })),
      }),
      { owner: "statement", prefix: "statement" },
    );
  });
}
void test("Git excerpts enforce workspace read access, evidence, and exact bounded lines", async () => {
  const { k, read, deny } = await start();
  try {
    const range = (await read({ ...request, lineStart: 1, lineEnd: 3 })) as {
      status: string;
      lines: number[];
      content: string;
    };
    assert.equal(range.status, "found");
    assert.deepEqual(range.lines, [1, 2, 3]);
    assert.match(range.content, /import/);
    const lines = [1, 63, 90, 91, 92, 93, 94, 95, 96];
    const sparse = (await read({ ...request, lines })) as typeof range;
    assert.deepEqual(sparse.lines, lines);
    assert.equal(sparse.content.split("\n").length, lines.length);
    assert.deepEqual(await read({ ...request, commitSha: "ffffffff" }), { status: "missing" });
    await assert.rejects(read({ ...request, path: "../outside" }), /invalid input/i);
    await assert.rejects(read({ ...request, sourceId: "different-file" }), /operation failed/i);
    deny();
    await assert.rejects(read(request), /operation failed/i);
  } finally {
    await k.stop();
  }
});
