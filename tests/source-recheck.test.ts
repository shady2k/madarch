import assert from "node:assert/strict";
import { test } from "node:test";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { operations, operationRegistry, type OperationProvider } from "../packages/contracts/operations/src/index.ts";
import { gitSource } from "../packages/contracts/source/src/index.ts";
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

const sha = async (text: string) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
const oldSha = "a".repeat(40);
const currentSha = "b".repeat(40);
const snapshot = (commitSha: string, lines: string[]) => {
  const content = `${lines.join("\n")}\n`;
  return {
    kind: "git",
    repository: "fixture",
    commitSha,
    files: [{ path, content, bytes: content.length, binary: false, digest: commitSha }],
  };
};
const oldFragment = "const a = 1;\nconst b = 2;\n";
async function startRecheck(currentLines = ["const a = 1;", "const b = 2;", "const now = true;"], empty = false) {
  const host = createTestHost("fixture", "recheck", ["file.read", "statement.read", "statement.write"]);
  let captured: unknown;
  const current = snapshot(currentSha, currentLines);
  if (empty) current.files = [];
  const snapshots: Record<string, unknown> = { [oldSha]: snapshot(oldSha, ["const a = 1;", "const b = 2;", "const old = true;"]), [currentSha]: current };
  const fakeGit = {
    manifest: { id: gitSource.name, requires: [], provides: [gitSource.name] },
    setup(ctx: { provide: (token: typeof gitSource, value: unknown) => void }) {
      ctx.provide(gitSource, {
        snapshot: (selection: { revision?: string }) => Promise.resolve(snapshots[selection.revision ?? currentSha]),
      });
    },
  };
  const k = createKernel({
    plugins: [
      fakeGit as never,
      createSourceExcerpt(),
      createOperations({
        host,
        providers: [],
        allowRegistration: true,
        providerAvailability: () => () => true,
      }),
    ],
    grants: {
      [gitSource.name]: { read: [], provide: [gitSource.name] },
      operations: { read: [], provide: [operations.name, operationRegistry.name] },
      "source-excerpt": { read: [gitSource.name, operations.name, operationRegistry.name], provide: [] },
    },
  });
  await k.start();
  const digest = await sha(oldFragment);
  await k.use(operationRegistry, (reg) => {
    reg.register(describe("file", { entity: { path } }), { owner: "file", prefix: "file" });
    const statement: OperationProvider = {
      owner: "statement",
      prefix: "statement",
      operations: [
        {
          name: "statement.dependents",
          description: "Fixture",
          permission: "statement.read",
          mode: "read",
          inputSchema: { parse: (v) => v },
          handler: () =>
            Promise.resolve({
              items: [
                {
                  outgoing: [
                    {
                      id: "edge-1",
                      relationType: "grounded-in",
                      toId: request.sourceId,
                      note: "1,2",
                      evidence: { path, lineStart: 1, lineEnd: 2, commitSha: oldSha, digest },
                    },
                  ],
                },
              ],
            }),
        },
        {
          name: "statement.recheck-source",
          description: "Fixture",
          permission: "statement.write",
          mode: "write",
          inputSchema: { parse: (v) => v },
          handler: (input: unknown) => {
            captured = input;
            return Promise.resolve({ outcome: "committed", invalidatedIds: [], refreshedEdgeIds: ["edge-1"] });
          },
        },
      ],
    };
    reg.register(statement, { owner: "statement", prefix: "statement" });
  });
  return {
    k,
    digest,
    captured: () => captured as { commitSha: string; checks: Array<{ edgeId: string; outcome: string; digest?: string; reason?: string }> },
    recheck: (input: unknown) => k.use(operations, (ops) => ops.invoke("source.recheck", input)),
  };
}
void test("recheck compares cited fragments across commits and reports missing files", async () => {
  const { k, digest, captured, recheck } = await startRecheck();
  try {
    const result = (await recheck({ sourceId: request.sourceId, requestId: "same-fragment" })) as Record<string, unknown>;
    assert.equal(result.commitSha, currentSha);
    assert.equal(result.checked, 1);
    assert.equal(captured().commitSha, currentSha);
    assert.deepEqual(captured().checks, [{ edgeId: "edge-1", outcome: "unchanged", digest }]);
  } finally {
    await k.stop();
  }
  const changed = await startRecheck(["const a = 1;", "const b = 99;", "const now = true;"]);
  try {
    await changed.recheck({ sourceId: request.sourceId, requestId: "changed-fragment" });
    assert.deepEqual(changed.captured().checks, [
      { edgeId: "edge-1", outcome: "changed", reason: "Source fragment changed" },
    ]);
  } finally {
    await changed.k.stop();
  }
  const missing = await startRecheck(undefined, true);
  try {
    await missing.recheck({ sourceId: request.sourceId, requestId: "missing-file" });
    assert.deepEqual(missing.captured().checks, [
      { edgeId: "edge-1", outcome: "missing", reason: "Source file missing" },
    ]);
  } finally {
    await missing.k.stop();
  }
});
