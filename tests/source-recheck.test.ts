import assert from "node:assert/strict";
import { test } from "node:test";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { graphRow, type GraphRow, type GraphValue } from "../packages/contracts/graph/src/index.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import {
  defineOperation,
  operations,
  operationRegistry,
  type OperationProvider,
} from "../packages/contracts/operations/src/index.ts";
import type { RecheckInput } from "../plugins/platform/source-excerpt/src/recheck-input.ts";
import { gitSource, type SourceSnapshot } from "../packages/contracts/source/src/index.ts";
import { createSourceExcerpt } from "../plugins/platform/source-excerpt/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createTestHost } from "./dev-workspace-graph.ts";

const path = "packages/kernel/src/composition.ts";
const request = { path, commitSha: "ccc39c917", statementId: "statement-fixture", sourceId: "file-fixture" };
const anyObject = { type: "object", additionalProperties: false, properties: {} } as const;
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
      inputSchema: anyObject,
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
const snapshot = (commitSha: string, lines: string[]): SourceSnapshot => {
  const content = `${lines.join("\n")}\n`;
  return {
    kind: "git",
    repository: "fixture",
    commitSha,
    files: [{ path, content, bytes: content.length, binary: false, digest: commitSha }],
  };
};
const oldFragment = "const a = 1;\nconst b = 2;\n";
const defaultLines = ["const a = 1;", "const b = 2;", "const now = true;"];
const sourceRecheck = defineOperation<RecheckInput, GraphRow>("source.recheck", (raw) => graphRow.parse(raw));
type Snapshot = ReturnType<typeof snapshot>;

function snapshotsFor(currentLines: string[], empty: boolean) {
  const current = snapshot(currentSha, currentLines);
  return {
    [oldSha]: snapshot(oldSha, ["const a = 1;", "const b = 2;", "const old = true;"]),
    [currentSha]: empty ? { ...current, files: [] } : current,
  } as Record<string, Snapshot>;
}
function fakeGit(snapshots: Record<string, Snapshot>): Plugin {
  return {
    manifest: { version: "0.1.0", id: gitSource.name, requires: [], provides: [gitSource] },
    setup(ctx) {
      ctx.provide(gitSource, {
        type: { title: {}, field: {} },
        inspect: () => Promise.reject(new Error("Unexpected inspection")),
        snapshotAt: () => Promise.reject(new Error("Unexpected cache access")),
        remove: () => Promise.reject(new Error("Unexpected cache removal")),
        snapshot: (selection) => {
          const result = snapshots[selection.revision ?? currentSha];
          assert.ok(result);
          return Promise.resolve(result);
        },
      });
    },
  };
}
function dependentsProvider(digest: string): OperationProvider {
  const outgoing = [
    {
      id: "edge-1",
      relationType: "grounded-in",
      toId: request.sourceId,
      note: "1,2",
      evidence: { path, lineStart: 1, lineEnd: 2, commitSha: oldSha, digest },
    },
  ];
  return {
    owner: "statement",
    prefix: "statement",
    operations: [
      {
        name: "statement.dependents",
        description: "Fixture",
        locales: { en: { title: "Statement dependents" }, ru: { title: "Зависимые утверждения" } },
        permission: "statement.read",
        mode: "read",
        inputSchema: anyObject,
        handler: () => Promise.resolve({ items: [{ outgoing }] }),
      },
    ],
  };
}
function recheckProvider(onInput: (input: GraphRow) => void): OperationProvider {
  return {
    owner: "statement",
    prefix: "statement",
    operations: [
      {
        name: "statement.recheck-source",
        description: "Fixture",
        locales: { en: { title: "Recheck source" }, ru: { title: "Перепроверка источника" } },
        permission: "statement.write",
        mode: "write",
        inputSchema: anyObject,
        handler: (input) => {
          onInput(graphRow.parse(input));
          return Promise.resolve({ outcome: "committed", invalidatedIds: [], refreshedEdgeIds: ["edge-1"] });
        },
      },
    ],
  };
}
async function registerFixtures(
  k: ReturnType<typeof createKernel>,
  digest: string,
  onInput: (input: GraphRow) => void,
) {
  await k.use(operationRegistry, (reg) => {
    reg.register(describe("file", { entity: { path } }), { owner: "file", prefix: "file" });
    reg.register(dependentsProvider(digest), { owner: "statement", prefix: "statement" });
    reg.register(recheckProvider(onInput), { owner: "statement", prefix: "statement" });
  });
}
async function startRecheck(currentLines = defaultLines, empty = false) {
  const host = createTestHost("fixture", "recheck", ["file.read", "statement.read", "statement.write"]);
  let captured: GraphRow | undefined;
  const validator = { compile: () => () => {}, assertInput: () => {} };
  const k = createKernel({
    plugins: [
      fakeGit(snapshotsFor(currentLines, empty)),
      createSourceExcerpt(),
      createOperations({
        host,
        providers: [],
        allowRegistration: true,
        providerAvailability: () => () => true,
        validator,
      }),
    ],
    grants: {
      [gitSource.name]: { read: [], provide: [gitSource] },
      operations: { read: [], provide: [operations, operationRegistry] },
      "source-excerpt": { read: [gitSource, operations, operationRegistry], provide: [] },
    },
  });
  await k.start();
  const digest = await sha(oldFragment);
  await registerFixtures(k, digest, (input) => {
    captured = input;
  });
  return {
    k,
    digest,
    captured: () => {
      assert.ok(captured);
      return captured;
    },
    recheck: (input: RecheckInput) => k.use(operations, (ops) => sourceRecheck.call(ops, input)),
  };
}
void test("recheck compares cited fragments across commits and reports missing files", async () => {
  const { k, digest, captured, recheck } = await startRecheck();
  try {
    const result = await recheck({ sourceId: request.sourceId, requestId: "same-fragment" });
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
