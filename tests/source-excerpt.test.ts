import assert from "node:assert/strict";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { graphRow, type GraphValue } from "../packages/contracts/graph/src/index.ts";
import {
  defineOperation,
  operations,
  operationRegistry,
  type OperationProvider,
} from "../packages/contracts/operations/src/index.ts";
import { gitSource } from "../packages/contracts/source/src/index.ts";
import { createGitSource } from "../plugins/source/git/src/index.ts";
import { createSourceExcerpt } from "../plugins/platform/source-excerpt/src/index.ts";
import { fileKind } from "../plugins/entity/file/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createTestHost } from "./dev-workspace-graph.ts";
import { idSchema } from "../plugins/entity/task/src/input.operation-schemas.ts";

const path = "packages/kernel/src/composition.ts";
const request = { path, commitSha: "ccc39c917", statementId: "statement-fixture", sourceId: "file-fixture" };

void test("Git uses a fixed system PATH that includes NixOS", () => {
  const source = readFileSync(new URL("../plugins/source/git/src/git-io.ts", import.meta.url), "utf8");
  assert.match(source, /^\s*PATH: "\/usr\/bin:\/bin:\/run\/current-system\/sw\/bin",$/m);
});

type ExcerptRequest = typeof request & { lines?: number[]; lineStart?: number; lineEnd?: number };
const sourceExcerpt = defineOperation<ExcerptRequest, ReturnType<typeof graphRow.parse>>("source.excerpt", (raw) =>
  graphRow.parse(raw),
);

const describe = (prefix: string, value: GraphValue): OperationProvider => ({
  owner: prefix,
  prefix,
  operations: [
    {
      name: `${prefix}.get`,
      description: "Fixture",
      locales: { en: { title: `Read ${prefix}` }, ru: { title: `Чтение ${prefix}` } },
      permission: `${prefix}.read`,
      mode: "read",
      inputSchema: idSchema,
      handler: () => Promise.resolve(value),
    },
  ],
});
async function start(git = createGitSource(process.cwd())) {
  const host = createTestHost("fixture", "excerpt", ["file.read", "statement.read"]);
  let fileEnabled = true;
  const k = createKernel({
    plugins: [
      git,
      createSourceExcerpt({ entityKind: fileKind }),
      createOperations({
        validator: createContractValidator(),
        host,
        providers: [],
        allowRegistration: true,
        providerAvailability: () => (owner) => owner !== "file" || fileEnabled,
      }),
    ],
    grants: {
      [gitSource.name]: { read: [], provide: [gitSource] },
      operations: { read: [], provide: [operations, operationRegistry] },
      "source-excerpt": { read: [gitSource, operations, operationRegistry], provide: [] },
    },
  });
  await k.start();
  await registerFixtures(k);
  return {
    k,
    read: (input: ExcerptRequest) => k.use(operations, (ops) => sourceExcerpt.call(ops, input)),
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
          note: "1,63,90–96",
          evidence: { path, commitSha, lineStart: 1, lineEnd: 96 },
        })),
      }),
      { owner: "statement", prefix: "statement" },
    );
  });
}
void test("Git excerpts enforce workspace read access, evidence, and exact bounded lines", async () => {
  const { k, read, deny } = await start();
  try {
    const descriptor = await k.use(operations, (ops) => ops.describe("source.excerpt"));
    assert.equal(descriptor?.entityKind, "code.file");
    const range = await read({ ...request, lineStart: 1, lineEnd: 1 });
    assert.equal(range.status, "found");
    assert.deepEqual(range.lines, [1]);
    assert.ok(typeof range.content === "string");
    assert.match(range.content, /import/);
    const lines = [1, 63, 90, 91, 92, 93, 94, 95, 96];
    const sparse = await read({ ...request, lines });
    assert.deepEqual(sparse.lines, lines);
    assert.deepEqual(await read(request), sparse);
    assert.ok(typeof sparse.content === "string");
    assert.equal(sparse.content.split("\n").length, lines.length);
    await assert.rejects(read({ ...request, lines: [1, 5] }), /operation failed/i);
    await assert.rejects(read({ ...request, lineStart: 1, lineEnd: 2 }), /operation failed/i);
    assert.deepEqual(await read({ ...request, commitSha: "ffffffff" }), { status: "missing" });
    await assert.rejects(read({ ...request, path: "../outside" }), /invalid input/i);
    await assert.rejects(read({ ...request, sourceId: "different-file" }), /operation failed/i);
    deny();
    await assert.rejects(read(request), /operation failed/i);
  } finally {
    await k.stop();
  }
});

void test("an unrelated resolved commit cannot supply the requested excerpt", async () => {
  const { k, read } = await start({
    manifest: { version: "0.1.0", id: gitSource.name, requires: [], provides: [gitSource] },
    setup(ctx) {
      ctx.provide(gitSource, {
        type: { title: {}, field: {} },
        inspect: () => Promise.reject(new Error("unused")),
        snapshotAt: () => Promise.reject(new Error("unused")),
        remove: () => Promise.resolve(),
        snapshot: () =>
          Promise.resolve({
            kind: "git",
            repository: "fixture",
            commitSha: "a".repeat(40),
            files: [{ path, content: "not the cited revision", bytes: 22, binary: false, digest: "fixture" }],
          }),
      });
    },
  });
  try {
    assert.deepEqual(await read({ ...request, lines: [1] }), { status: "missing" });
  } finally {
    await k.stop();
  }
});
