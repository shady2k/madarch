import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { graph, GRAPH_EVENTS, graphStorage } from "../packages/contracts/graph/src/index.ts";
import {
  operationRegistry,
  operations,
  operationWriteTransaction,
  type OperationContext,
  type Operations,
} from "../packages/contracts/operations/src/index.ts";
import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { allowsEntityRelation, entityReferencePolicy, wireEntityPlugins } from "../apps/madarch/src/entities.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createGraphOperations, graphOperations } from "../plugins/data/graph-operations/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";

type HostMode = "cli" | "system";

const scopeOf = (ctx: Pick<OperationContext, "workspaceId" | "principal" | "revision" | "audit">) => ({
  graphId: ctx.workspaceId,
  subject: ctx.principal.id,
  revision: ctx.revision,
  ...(ctx.audit ? { audit: ctx.audit } : {}),
});

const hostOf = (permissions: readonly string[], mode: () => HostMode) => ({
  current: () => {
    const via = mode();
    return {
      principal: { id: via === "cli" ? "contract-test-agent" : "contract-test-system" },
      ...(via === "cli"
        ? { actor: { id: "contract-test-agent", kind: "agent" as const, name: "Contract Test Agent" } }
        : {}),
      workspaceId: "contract-test-ws",
      revision: "1",
      permissions,
      via,
      opaque: undefined,
      signal: new AbortController().signal,
    };
  },
  subscribe: () => () => {},
});

const typesListSchema = z.object({ types: z.array(z.object({ type: z.string(), title: z.string().optional() })) });
const examplePlaceholderSchema = z.object({
  path: z.string(),
  kind: z.enum(["owner", "relation", "target"]),
  targetTypes: z.array(z.string()),
  count: z.number().optional(),
  dependsOn: z.string().optional(),
});
const typeDetailSchema = z.object({
  type: z.string(),
  writeExample: z.record(z.string(), z.unknown()).optional(),
  batchExample: z
    .object({
      input: z.object({ key: z.string(), writes: z.array(z.record(z.string(), z.unknown())) }),
      placeholders: z.array(examplePlaceholderSchema).optional(),
    })
    .optional(),
  nativeExample: z
    .object({
      operation: z.string(),
      input: z.record(z.string(), z.unknown()),
      placeholders: z.array(examplePlaceholderSchema).optional(),
    })
    .optional(),
});
const writeResultSchema = z.object({
  outcome: z.string(),
  written: z.boolean(),
  replayed: z.boolean().optional(),
  dryRun: z.boolean().optional(),
  valid: z.boolean().optional(),
  results: z.array(z.unknown()).optional(),
  problems: z.array(z.unknown()).optional(),
});
const eventsListSchema = z.object({ items: z.array(z.record(z.string(), z.unknown())) });

const allPermissions = (providers: readonly { readonly prefix: string }[]) => [
  ...new Set([
    ...providers.flatMap(({ prefix }) => [`${prefix}.read`, `${prefix}.write`]),
    "graph.read",
    "graph.write",
    "graph.apply",
    "events.audit.read",
  ]),
];

function buildKernel(getMode: () => HostMode) {
  const wiring = wireEntityPlugins({ resolveScope: scopeOf, pageSize: 200, now: () => "2026-12-20T00:00:00.000Z" });
  const perms = allPermissions(wiring.providers);
  const graphOps = createGraphOperations({ resolveScope: scopeOf, onAccessChange: () => () => {}, atomicWrites: true });
  const eventsOps = createGraphOperations({ resolveScope: scopeOf, onAccessChange: () => () => {}, mode: "events" });
  return createKernel({
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
    plugins: [
      createMemoryGraphStorage(),
      createGraph(allowsEntityRelation, entityReferencePolicy),
      graphOps,
      eventsOps,
      ...wiring.plugins,
      createOperations({
        host: hostOf(perms, getMode),
        providers: [{ token: graphOperations, owner: "graph-operations", prefix: "graph" }, ...wiring.providers],
        validator: createContractValidator(),
        allowRegistration: true,
      }),
    ],
    grants: {
      "graph-storage-memory": { read: [], provide: [graphStorage] },
      "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
      "graph-operations": { read: [graph], provide: [graphOperations, operationWriteTransaction] },
      "events-operations": { read: [graph, operationRegistry], provide: [] },
      ...wiring.grants,
      operations: { read: [graphOperations, ...wiring.opReads], provide: [operations, operationRegistry] },
    },
  });
}

async function runWriteExamples(api: Operations, _setMode: (next: HostMode) => void): Promise<void> {
  const requiredTypes = [
    "requirement",
    "state",
    "transition",
    "test-case",
    "acceptance-criterion",
    "role",
    "use-case",
  ] as const;
  const listed = typesListSchema.parse(await api.invoke("graph.types", {}));
  assert.ok(listed.types.length > 0, "expected enabled entity types");
  const byType = new Map<string, z.infer<typeof typeDetailSchema>>();
  for (const type of [...requiredTypes, "adr"]) {
    const detail = typeDetailSchema.parse(await api.invoke("graph.types", { type }));
    byType.set(type, detail);
  }

  for (const type of requiredTypes) {
    const detail = byType.get(type);
    assert.ok(detail, `missing discovery detail for ${type}`);
    if (detail.writeExample) {
      const dryRun = writeResultSchema.parse(
        await api.invoke("graph.write", { ...detail.writeExample, key: `dry-${type}`, dryRun: true }),
      );
      assert.equal(dryRun.outcome, "rolled_back", `dryRun failed for ${type}: ${JSON.stringify(dryRun)}`);
      assert.equal(dryRun.valid, true, `dryRun invalid for ${type}: ${JSON.stringify(dryRun)}`);
      assert.equal(dryRun.written, false);
      const committed = writeResultSchema.parse(
        await api.invoke("graph.write", { ...detail.writeExample, key: `commit-${type}` }),
      );
      assert.equal(committed.outcome, "committed", `commit failed for ${type}: ${JSON.stringify(committed)}`);
      assert.equal(committed.written, true);
      assert.notEqual(committed.replayed, true);
      continue;
    }
    assert.ok(detail.batchExample, `expected writeExample or batchExample for ${type}`);
    assert.ok(detail.batchExample.input.writes.length >= 1, `expected batch write entry for ${type}`);
    const receipt = writeResultSchema.parse(
      await api.invoke("graph.write", { ...detail.batchExample.input, key: `dry-${type}`, dryRun: true }),
    );
    // Schema validation passed inside prepareWrite; only policy/missing-owner gaps occur when placeholders are unsubstituted.
    const schemaKeywords = new Set([
      "required",
      "additionalProperties",
      "type",
      "enum",
      "pattern",
      "minLength",
      "maxLength",
      "minItems",
      "maxItems",
    ]);
    const schemaErrors = (receipt.problems as { code?: string }[] | undefined)?.filter((p) =>
      schemaKeywords.has(p.code ?? ""),
    );
    assert.deepEqual(schemaErrors ?? [], [], `unexpected schema errors for ${type}: ${JSON.stringify(receipt)}`);
  }

  // Verify ADR native route directly.
  const adr = byType.get("adr");
  assert.ok(adr?.nativeExample, "ADR discovery must provide nativeExample");
  const nativeInput = { ...adr.nativeExample.input, requestId: "contract-native-adr-1" };
  const adrSaved = (await api.invoke(adr.nativeExample.operation, nativeInput)) as {
    outcome?: string;
    gaps?: { code?: string }[];
  };
  assert.ok(
    adrSaved.outcome === "committed" || adrSaved.gaps?.some((g) => g.code === "unverified_evidence"),
    `unexpected native adr.create outcome: ${JSON.stringify(adrSaved)}`,
  );

  // Verify transition declares owner and two state relations sharing state-belongs-to-machine.
  const transition = byType.get("transition");
  assert.ok(
    transition?.batchExample?.placeholders?.some((p) => p.kind === "owner" && p.targetTypes[0] === "state-machine"),
  );
  assert.ok(
    transition?.batchExample?.placeholders?.some(
      (p) => p.kind === "relation" && p.dependsOn === "state-belongs-to-machine",
    ),
  );
  // Negative case: transition referencing a state owned by another machine (or invalid/missing target) must be rejected.
  const crossMachine = writeResultSchema.parse(
    await api.invoke("graph.write", {
      key: "neg-cross-machine-transition",
      dryRun: true,
      writes: [
        {
          type: "transition",
          action: "create",
          input: {
            name: "Invalid Cross-Machine Transition",
            ownerId: "missing-machine-a",
            requiredRelations: {
              "transition-from": ["missing-state-a1"],
              "transition-to": ["missing-state-b1"],
            },
          },
        },
      ],
    }),
  );
  assert.equal(crossMachine.outcome, "rolled_back");
  assert.notEqual(crossMachine.valid, true, "cross-machine state reference must be rejected");
}

async function runNegativePolicyChecks(api: Operations): Promise<void> {
  await assert.rejects(
    () =>
      api.invoke("requirement.create", {
        requestId: "neg-slug",
        title: "REQ-001",
        statement: "After saving a change, keep its receipt.",
        status: "draft",
      }),
    /technical slug or ID|Invalid/,
  );
  const ungrounded = (await api.invoke("requirement.create", {
    requestId: "neg-ungrounded",
    statement: "After saving a change, keep its receipt.",
    status: "draft",
  })) as { outcome?: string; gaps?: { code?: string }[] };
  assert.equal(ungrounded.outcome, "rolled_back");
  assert.ok(ungrounded.gaps?.some((gap) => gap.code === "unverified_evidence"));
  await assert.rejects(
    () =>
      api.invoke("statement.relation.link", {
        requestId: "neg-evidence",
        fromId: "statement-1",
        toId: "quote-1",
        relationType: "grounded-in",
      }),
    /Evidence required|Evidence source unavailable|Invalid/,
  );
}

async function runEnsureDefaultsCheck(api: Operations, setMode: (next: HostMode) => void): Promise<void> {
  setMode("system");
  assert.ok(api.describe("data-query.ensure-defaults"), "data-query.ensure-defaults must be registered");
  const before = eventsListSchema.parse(await api.invoke("events.list", { category: "changes", limit: 200 }));
  assert.equal(before.items.length, 0, "fresh graph changes feed must start empty");
  const first = (await api.invoke("data-query.ensure-defaults", {})) as { queries: readonly { created: boolean }[] };
  assert.ok(
    first.queries.some((q) => q.created),
    "first ensure-defaults must create default queries",
  );
  const afterFirst = eventsListSchema.parse(await api.invoke("events.list", { category: "changes", limit: 200 }));
  assert.equal(afterFirst.items.length, 0, "first ensure-defaults must keep changes feed empty");
  const second = (await api.invoke("data-query.ensure-defaults", {})) as { queries: readonly { created: boolean }[] };
  assert.ok(
    second.queries.every((q) => !q.created),
    "second ensure-defaults must be idempotent",
  );
  const afterSecond = eventsListSchema.parse(await api.invoke("events.list", { category: "changes", limit: 200 }));
  assert.equal(afterSecond.items.length, 0, "second ensure-defaults must keep changes feed empty");
}

void test(
  "full apps/madarch registry contract executes types writeExamples and enforces policies",
  { timeout: 15_000 },
  async () => {
    let mode: HostMode = "cli";
    const kernel = buildKernel(() => mode);
    await kernel.start();
    try {
      await kernel.use(operations, async (api) => {
        await runWriteExamples(api, (next) => {
          mode = next;
        });
        await runNegativePolicyChecks(api);
      });
    } finally {
      await kernel.stop();
    }
  },
);

void test(
  "fresh graph ensure-defaults keeps system receipts out of changes and is idempotent",
  { timeout: 15_000 },
  async () => {
    let mode: HostMode = "system";
    const kernel = buildKernel(() => mode);
    await kernel.start();
    try {
      await kernel.use(operations, (api) =>
        runEnsureDefaultsCheck(api, (next) => {
          mode = next;
        }),
      );
    } finally {
      await kernel.stop();
    }
  },
);
