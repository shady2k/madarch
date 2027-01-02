import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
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
import { CLI_PROCESS_TIMEOUT_MS, cliTest } from "./cli-timeout.ts";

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
        expected: "Human-readable title",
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
      await run((args) =>
        runCli(args, {
          operations: ops,
          health: () => ({ live: true, ready: true }),
          observability: kernel.observability,
        }),
      );
    });
  } finally {
    await kernel.stop();
  }
}

type Envelope = {
  ok: boolean;
  data?: Record<string, unknown>;
  error?: {
    code: string;
    message: string;
    field: string;
    reason: string;
    nextAction: string;
    problems?: Array<{ code: string; field: string; reason: string; nextAction: string; expected?: string }>;
    details?: Record<string, unknown>;
  };
};

void test("types supports multi-type query beyond 20 items and neutral unavailable envelope", () =>
  withCli(async (cli) => {
    const listText = await cli(["types"]);
    assert.equal(listText.exitCode, 0);
    assert.equal(listText.format, "text");
    assert.equal(listText.stream, "stdout");
    assert.match(String(listText.output), /\nNext: madarch types <type>$/);

    const names = Array.from({ length: 21 }, (_, idx) => (idx % 2 === 0 ? "task" : "defect"));
    const multiJson = await cli(["types", ...names, "--json"]);
    assert.equal(multiJson.exitCode, 0);
    const multiBody = multiJson.output as Envelope;
    assert.equal(multiBody.ok, true);
    assert.equal((multiBody.data?.results as unknown[]).length, 21);

    const mixed = await cli(["types", "task", "nonexistent", "--json"]);
    assert.equal(mixed.exitCode, 1);
    const mixedBody = mixed.output as Envelope;
    assert.equal(mixedBody.ok, false);
    assert.equal(mixedBody.error?.code, "type_unavailable");
    assert.doesNotMatch(JSON.stringify(mixedBody), /check_grant|madarch connect/);
    const rows = mixedBody.error.details?.results as Array<{ type: string; status?: string }>;
    const [firstRow, secondRow] = rows;
    assert.ok(firstRow);
    assert.ok(secondRow);
    assert.equal(firstRow.type, "task");
    assert.equal(secondRow.status, "unavailable");

    const missingText = await cli(["types", "nonexistent"]);
    assert.equal(missingText.exitCode, 1);
    assert.equal(missingText.stream, "stderr");
    assert.match(String(missingText.output), /not registered, enabled, or visible/);
  }));

void test("write rolled_back and unknown exit non-zero with structured error envelope, valid dry-run exits zero", () =>
  withCli(async (cli) => {
    const payload = JSON.stringify([{ type: "task", action: "create", input: { title: "bad-slug" } }]);
    const rollback = await cli(["write", "--key", "k1", "--writes", payload]);
    assert.equal(rollback.exitCode, 1);
    assert.equal(rollback.stream, "stderr");
    assert.match(String(rollback.output), /Expected: Human-readable title/);
    assert.match(String(rollback.output), /Next: Provide a human-readable title\./);
    assert.doesNotMatch(String(rollback.output), /[{[]/);

    const rollbackJson = await cli(["write", "--key", "k1", "--writes", payload, "--json"]);
    assert.equal(rollbackJson.exitCode, 1);
    const env = rollbackJson.output as Envelope;
    assert.equal(env.ok, false);
    assert.equal(env.error?.code, "write_rolled_back");
    const firstProblem = env.error.problems?.[0];
    assert.ok(firstProblem);
    assert.equal(firstProblem.expected, "Human-readable title");

    const unknownWrite = await cli(["write", "--key", "unknown-key", "--writes", payload, "--json"]);
    assert.equal(unknownWrite.exitCode, 1);
    assert.equal((unknownWrite.output as Envelope).error?.code, "write_unknown");

    const unknownText = await cli(["write", "--key", "unknown-key", "--writes", payload]);
    assert.equal(unknownText.exitCode, 1);
    assert.equal(unknownText.stream, "stderr");
    assert.match(String(unknownText.output), /outcome\tunknown/);
    assert.match(String(unknownText.output), /Next: check current graph state before retrying/);

    const validDry = await cli(["write", "--key", "valid-dry", "--dry-run", "--writes", payload, "--json"]);
    assert.equal(validDry.exitCode, 0);
    assert.equal((validDry.output as Envelope).ok, true);
  }));

void test("invoke with broken JSON returns structured invalid_json error envelope", () =>
  withCli(async (cli) => {
    const brokenJson = await cli(["invoke", "graph.types", "{", "--json"]);
    assert.equal(brokenJson.exitCode, 1);
    const brokenEnv = brokenJson.output as Envelope;
    assert.equal(brokenEnv.ok, false);
    assert.equal(brokenEnv.error?.code, "invalid_json");
    assert.equal(brokenEnv.error.field, "/json");
    assert.ok(brokenEnv.error.nextAction);
  }));

void test("formatGraph preserves nested object fields, mixed scalars, refs, and expected values", () => {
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

  const receipt = formatGraph(
    {
      outcome: "committed",
      written: true,
      results: [{ ref: "t1", status: "created", action: "create", id: "id-1", version: 1 }],
    },
    "graph.write",
  );
  assert.match(receipt, /t1\tcreated\tcreate\tid-1\tv1/);
});

function assertMatrixStdout(stdout: string, expected: RegExp | "empty" | "json-ok" | "json-err", label: string) {
  if (expected === "empty") assert.equal(stdout, "", label);
  else if (expected === "json-err") {
    const body = JSON.parse(stdout) as Envelope;
    assert.equal(body.ok, false, label);
    assert.ok(body.error?.code && body.error.field && body.error.reason && body.error.nextAction);
  } else if (expected === "json-ok") assert.equal((JSON.parse(stdout) as Envelope).ok, true);
  else assert.match(stdout, expected, label);
}

function assertMatrixRow(row: {
  args: string[];
  status: number;
  stdout: RegExp | "empty" | "json-ok" | "json-err";
  stderr: RegExp | "empty";
}) {
  const res = spawnSync("bun", ["apps/madarch/src/main.ts", ...row.args], {
    encoding: "utf8",
    timeout: CLI_PROCESS_TIMEOUT_MS,
  });
  const label = row.args.join(" ");
  assert.equal(res.status, row.status, label);
  assertMatrixStdout(res.stdout, row.stdout, label);
  if (row.stderr === "empty") assert.equal(res.stderr, "", label);
  else assert.match(res.stderr, row.stderr, label);
}

cliTest("CLI matrix checks physical stdout, stderr, and exit codes across modes", () => {
  const cases: Parameters<typeof assertMatrixRow>[0][] = [
    { args: ["status", "--api-url", "http://127.0.0.1:1"], status: 1, stdout: "empty", stderr: /live\tfalse/ },
    { args: ["status", "--api-url", "http://127.0.0.1:1", "--json"], status: 1, stdout: "json-err", stderr: "empty" },
    { args: ["types", "task", "--query", "task"], status: 1, stdout: "empty", stderr: /Next:/ },
    { args: ["types", "task", "--query", "task", "--json"], status: 1, stdout: "json-err", stderr: "empty" },
    { args: ["serve", "--json"], status: 1, stdout: "empty", stderr: /serve does not support --json/ },
    { args: ["mcp", "--json"], status: 1, stdout: "empty", stderr: /mcp does not support --json/ },
  ];
  for (const row of cases) assertMatrixRow(row);
});
