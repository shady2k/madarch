import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { HostGrants } from "../packages/kernel/src/capabilities.ts";
import {
  operations,
  type EntitySchemaMetadata,
  type OperationProvider,
} from "../packages/contracts/operations/src/index.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { typesOperation } from "../plugins/data/graph-operations/src/types.ts";
import { formatGraph } from "../plugins/interface/cli/src/graph.ts";
import { runCli } from "../plugins/interface/cli/src/index.ts";

const graphToken: ServiceToken<OperationProvider> = { name: "graph.test", version: "1.0.0" };
const taskOpToken: ServiceToken<OperationProvider> = { name: "task.test", version: "1.0.0" };
const defectOpToken: ServiceToken<OperationProvider> = { name: "defect.test", version: "1.0.0" };

function schema(title: string, idPrefix: string): EntitySchemaMetadata {
  return { title, idPrefix, kind: "work", fieldRules: { title: { type: "text", requiredOnCreate: true } } };
}

function makeHost(types?: readonly string[]) {
  const ctrl = new AbortController();
  return {
    current: () => ({
      principal: { id: "cli-test", ...(types !== undefined ? { types: [...types] } : {}) },
      workspaceId: "ws-1",
      revision: "1",
      permissions: ["graph.read", "graph.write", "task.read", "defect.read"],
      opaque: {},
      signal: ctrl.signal,
    }),
    subscribe: () => () => {},
  };
}

function entityPlugin(
  id: string,
  token: ServiceToken<OperationProvider>,
  entityType: string,
  meta: EntitySchemaMetadata,
): Plugin {
  const provider: OperationProvider = {
    owner: entityType,
    prefix: entityType,
    operations: [
      {
        name: `${entityType}.read`,
        description: `Read ${entityType}`,
        locales: { en: { title: `Read ${entityType}` }, ru: { title: `Read ${entityType}` } },
        permission: `${entityType}.read`,
        mode: "read",
        entityType,
        entitySchema: () => meta,
        inputSchema: { type: "object", additionalProperties: false, properties: {} },
        handler: async () => Promise.resolve({}),
      },
    ],
  };
  return {
    manifest: { version: "0.1.0", id, requires: [], provides: [token] },
    setup: (ctx) => void ctx.provide(token, provider),
  };
}

function graphWriteResult(raw: unknown) {
  const input = raw as { dryRun?: boolean; key?: string };
  if (input.dryRun && input.key === "valid-dry") {
    return { outcome: "rolled_back", written: false, dryRun: true, valid: true };
  }
  if (input.key === "unknown-key") return { outcome: "unknown" };
  return {
    outcome: "rolled_back",
    written: false,
    problems: [
      {
        code: "invalid_input",
        path: "/writes/0/input/title",
        reason: "Slug names are forbidden.",
        nextAction: "Provide a human-readable title.",
      },
    ],
  };
}

function graphPlugin(): Plugin {
  const provider: OperationProvider = {
    owner: "graph-test",
    prefix: "graph",
    operations: [
      typesOperation,
      {
        name: "graph.write",
        description: "Write graph",
        locales: { en: { title: "Write graph" }, ru: { title: "Записать граф" } },
        permission: "graph.write",
        mode: "write",
        inputSchema: { type: "object", additionalProperties: false, properties: {} },
        handler: async (raw) => Promise.resolve(graphWriteResult(raw)),
      },
    ],
  };
  return {
    manifest: { version: "0.1.0", id: "graph-test", requires: [], provides: [graphToken] },
    setup: (ctx) => void ctx.provide(graphToken, provider),
  };
}

function makeKernel(types?: readonly string[]) {
  const grants: Record<string, HostGrants[string]> = {
    "graph-test": { read: [], provide: [graphToken] },
    "task-test": { read: [], provide: [taskOpToken] },
    "defect-test": { read: [], provide: [defectOpToken] },
    operations: { read: [graphToken, taskOpToken, defectOpToken], provide: [operations] },
  };
  return createKernel({
    plugins: [
      graphPlugin(),
      entityPlugin("task-test", taskOpToken, "task", schema("Task", "TSK")),
      entityPlugin("defect-test", defectOpToken, "defect", schema("Defect", "DEF")),
      createOperations({
        host: makeHost(types),
        validator: { compile: () => () => {}, assertInput: () => {} },
        providers: [
          { token: graphToken, owner: "graph-test", prefix: "graph" },
          { token: taskOpToken, owner: "task", prefix: "task" },
          { token: defectOpToken, owner: "defect", prefix: "defect" },
        ],
      }),
    ],
    grants,
  });
}

async function withCli(run: (cli: (args: string[]) => ReturnType<typeof runCli>) => Promise<void>) {
  const kernel = makeKernel(["*"]);
  await kernel.start();
  try {
    await kernel.use(operations, async (ops) => {
      await run((args) => runCli(args, { operations: ops, health: () => ({ live: true, ready: true }), observability: kernel.observability }));
    });
  } finally {
    await kernel.stop();
  }
}

void test("types supports multi-type query beyond 20 items and list footer hint", () =>
  withCli(async (cli) => {
    const listText = await cli(["types"]);
    assert.equal(listText.exitCode, 0);
    assert.equal(listText.format, "text");
    assert.match(String(listText.output), /task\tTask/);
    assert.match(String(listText.output), /defect\tDefect/);
    assert.match(String(listText.output), /\nNext: madarch types <type>$/);

    const names = Array.from({ length: 21 }, (_, idx) => (idx % 2 === 0 ? "task" : "defect"));
    const multiJson = await cli(["types", ...names, "--json"]);
    assert.equal(multiJson.exitCode, 0);
    const multiBody = multiJson.output as { results: Array<{ type: string }> };
    assert.equal(multiBody.results.length, 21);

    const multiText = await cli(["types", "task", "defect"]);
    assert.equal(multiText.exitCode, 0);
    assert.match(String(multiText.output), /type\ttask/);
    assert.match(String(multiText.output), /type\tdefect/);
    assert.doesNotMatch(String(multiText.output), /[{}]/);
  }));

void test("types reports neutral unavailable diagnostics without check_grant or madarch connect", () =>
  withCli(async (cli) => {
    const missingJson = await cli(["types", "nonexistent", "--json"]);
    assert.equal(missingJson.exitCode, 1);
    assert.deepEqual(missingJson.output, { status: "unavailable" });

    const mixed = await cli(["types", "task", "nonexistent", "--json"]);
    assert.equal(mixed.exitCode, 1);
    const mixedBody = mixed.output as { results: Array<{ type: string; status?: string }> };
    assert.equal(mixedBody.results[0]?.type, "task");
    assert.equal(mixedBody.results[1]?.status, "unavailable");

    const missingText = await cli(["types", "nonexistent"]);
    assert.equal(missingText.exitCode, 1);
    assert.doesNotMatch(String(missingText.output), /check_grant|madarch connect/);
    assert.match(String(missingText.output), /not registered, enabled, or visible/);
  }));

void test("write rolled_back and unknown exit non-zero, valid dry-run exits zero", () =>
  withCli(async (cli) => {
    const payload = JSON.stringify([{ type: "task", action: "create", input: { title: "bad-slug" } }]);
    const rollback = await cli(["write", "--key", "k1", "--writes", payload]);
    assert.equal(rollback.exitCode, 1);
    assert.equal(rollback.format, "text");
    assert.match(String(rollback.output), /outcome\trolled_back/);
    assert.match(String(rollback.output), /Next: Provide a human-readable title\./);
    assert.doesNotMatch(String(rollback.output), /[{[]/);

    const unknownWrite = await cli(["write", "--key", "unknown-key", "--writes", payload, "--json"]);
    assert.equal(unknownWrite.exitCode, 1);

    const validDry = await cli(["write", "--key", "valid-dry", "--dry-run", "--writes", payload, "--json"]);
    assert.equal(validDry.exitCode, 0);

    const invokedUnknown = await cli(["invoke", "graph.write", JSON.stringify({ key: "unknown-key", writes: [] })]);
    assert.equal(invokedUnknown.exitCode, 1);
  }));

void test("status accepts --json and validation/commander errors return structured problems", () =>
  withCli(async (cli) => {
    const statusJson = await cli(["status", "--json"]);
    assert.equal(statusJson.exitCode, 0);

    const conflict = await cli(["types", "task", "--query", "task", "--json"]);
    assert.equal(conflict.exitCode, 1);
    const conflictOut = conflict.output as {
      code?: string;
      problems?: Array<{ code: string; field: string; reason: string; nextAction: string }>;
    };
    assert.equal(conflictOut.code, "validation");
    assert.ok(conflictOut.problems?.length);
    assert.ok(conflictOut.problems[0].nextAction);

    const bad = await cli(["show", "n-1", "--limit", "999", "--json"]);
    assert.equal(bad.exitCode, 1);
    const out = bad.output as {
      code?: string;
      issues?: Array<{ path: string; message: string; fix: string }>;
      problems?: Array<{ code: string; field: string; reason: string; nextAction: string }>;
    };
    assert.equal(out.code, "validation");
    assert.ok(out.issues?.length);
    assert.ok(out.problems?.length);
    assert.equal(out.problems[0]?.field, "/limit");
    assert.ok(out.problems[0].reason);
    assert.ok(out.problems[0].nextAction);
  }));

void test("formatGraph preserves nested object fields and mixed array scalars without raw JSON", () => {
  const showOut = formatGraph(
    {
      status: "found",
      id: "n-1",
      type: "task",
      title: "Demo",
      fields: {
        ref: { id: "R1", state: "blocked" },
        mixed: [1, 0, false, { id: "R1", state: "blocked" }, "ok"],
      },
    },
    "graph.show",
  );
  assert.match(showOut, /ref\tid=R1 state=blocked/);
  assert.match(showOut, /mixed\t1, 0, false, id=R1 state=blocked, ok/);
  assert.doesNotMatch(showOut, /[{}]/);
});
