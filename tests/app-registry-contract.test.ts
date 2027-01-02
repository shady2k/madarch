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

type HostMode = "cli" | "system" | "web";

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

function buildKernel(getMode: () => HostMode, withEvidencePolicy = true) {
  const wiring = wireEntityPlugins({ resolveScope: scopeOf, pageSize: 200, now: () => "2026-12-20T00:00:00.000Z" });
  const perms = allPermissions(wiring.providers);
  const graphOps = createGraphOperations({ resolveScope: scopeOf, onAccessChange: () => () => {}, atomicWrites: true });
  const eventsOps = createGraphOperations({ resolveScope: scopeOf, onAccessChange: () => () => {}, mode: "events" });
  return createKernel({
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
    plugins: [
      createMemoryGraphStorage(),
      withEvidencePolicy ? createGraph(allowsEntityRelation, entityReferencePolicy) : createGraph(allowsEntityRelation),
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

function setAtPointer(target: Record<string, unknown>, pointer: string, value: unknown): void {
  const parts = pointer.split("/").filter(Boolean);
  let cursor: Record<string, unknown> = target;
  for (let i = 0; i < parts.length - 1; i += 1) {
    cursor = cursor[parts[i]!] as Record<string, unknown>;
  }
  cursor[parts[parts.length - 1]!] = value;
}

function getAtPointer(target: Record<string, unknown>, pointer: string): unknown {
  const parts = pointer.split("/").filter(Boolean);
  let cursor: unknown = target;
  for (const part of parts) {
    if (!cursor || typeof cursor !== "object") return undefined;
    cursor = (cursor as Record<string, unknown>)[part];
  }
  return cursor;
}

void test(
  "all 6 entity types and native ADR pass full dryRun -> commit -> readback via registered operations",
  { timeout: 20_000 },
  async () => {
    let mode: HostMode = "web";
    const kernel = buildKernel(() => mode, false);
    await kernel.start();
    try {
      await kernel.use(operations, async (api) => {
        const seed = async (type: string, input: Record<string, unknown>, key: string) => {
          mode = "web";
          const r = writeResultSchema.parse(
            await api.invoke("graph.write", { key, writes: [{ type, action: "create", input }] }),
          );
          assert.equal(r.outcome, "committed", `seed ${type} failed: ${JSON.stringify(r)}`);
          const id = (r.results?.[0] as { id?: string } | undefined)?.id;
          assert.ok(id, `seed ${type} missing id`);
          return id;
        };
        const systemId = await seed("software-system", { name: "Matrix System" }, "m-seed-sys");
        const productId = await seed("product", { name: "Matrix Product" }, "m-seed-prod");
        const repoId = await seed("repository", { name: "matrix-repo" }, "m-seed-repo");
        const fileId = await seed("file", { path: "src/matrix.ts", ownerId: repoId }, "m-seed-file");
        const machineA = await seed("state-machine", { name: "Matrix Machine A" }, "m-seed-ma");
        const machineB = await seed("state-machine", { name: "Matrix Machine B" }, "m-seed-mb");
        const stateA1 = await seed("state", { name: "Open", ownerId: machineA }, "m-seed-sa1");
        const stateA2 = await seed("state", { name: "Closed", ownerId: machineA }, "m-seed-sa2");
        const stateB1 = await seed("state", { name: "Foreign", ownerId: machineB }, "m-seed-sb1");
        const requirementId = await seed("requirement", { statement: "Matrix requirement." }, "m-seed-req");

        const byType: Record<string, readonly string[]> = {
          "software-system": [systemId],
          product: [productId],
          repository: [repoId],
          file: [fileId],
          "state-machine": [machineA, machineB],
          state: [stateA1, stateA2, stateB1],
          requirement: [requirementId],
        };

        const matrixTypes = ["state", "transition", "test-case", "acceptance-criterion", "role", "use-case"] as const;

        for (const type of matrixTypes) {
          mode = "cli";
          const detail = typeDetailSchema.parse(await api.invoke("graph.types", { type }));
          mode = "web";
          assert.ok(detail.batchExample, `expected batchExample for ${type}`);
          const payload = structuredClone(detail.batchExample.input);
          for (const ph of detail.batchExample.placeholders ?? []) {
            const target = ph.targetTypes[0]!;
            if (ph.kind === "owner") {
              const id = target === "state-machine" ? machineA : byType[target]?.[0];
              assert.ok(id, `missing owner fixture for ${type}:${target}`);
              setAtPointer(payload, ph.path, id);
            } else if (ph.kind === "relation") {
              const pool = ph.dependsOn === "state-belongs-to-machine" ? [stateA1, stateA2] : (byType[target] ?? []);
              assert.ok(pool.length >= (ph.count ?? 1), `missing relation fixtures for ${type}:${target}`);
              setAtPointer(payload, ph.path, pool.slice(0, ph.count ?? 1));
            } else {
              const current = getAtPointer(payload, ph.path);
              const id = byType[target]?.[0];
              assert.ok(id, `missing target fixture for ${type}:${target}`);
              if (typeof current === "string" && current.startsWith("[")) {
                setAtPointer(payload, ph.path, current.replace(`<target:${ph.path.split("/").pop()}>`, id));
              } else {
                setAtPointer(payload, ph.path, id);
              }
            }
          }

          const beforeList = (await api.invoke(`${type}.list`, {})) as { items?: unknown[]; total?: number };
          const beforeCount = beforeList.total ?? beforeList.items?.length ?? 0;

          const dry = writeResultSchema.parse(
            await api.invoke("graph.write", { ...payload, key: `matrix-dry-${type}`, dryRun: true }),
          );
          assert.equal(dry.outcome, "rolled_back", `dryRun failed for ${type}: ${JSON.stringify(dry)}`);
          assert.equal(dry.valid, true, `dryRun invalid for ${type}: ${JSON.stringify(dry)}`);
          assert.equal(dry.written, false);

          const afterDry = (await api.invoke(`${type}.list`, {})) as { items?: unknown[]; total?: number };
          assert.equal(afterDry.total ?? afterDry.items?.length ?? 0, beforeCount, `dryRun mutated ${type}`);

          const committed = writeResultSchema.parse(
            await api.invoke("graph.write", { ...payload, key: `matrix-commit-${type}` }),
          );
          assert.equal(committed.outcome, "committed", `commit failed for ${type}: ${JSON.stringify(committed)}`);
          assert.equal(committed.written, true);
          assert.notEqual(committed.replayed, true);
          const createdId = (committed.results?.[0] as { id?: string } | undefined)?.id;
          assert.ok(createdId, `commit missing id for ${type}`);
          byType[type] = [...(byType[type] ?? []), createdId];

          const readBack = (await api.invoke(`${type}.get`, { id: createdId })) as {
            entity?: { id?: string };
            outgoing?: { relationType: string; toId: string }[];
          };
          assert.equal(readBack.entity?.id, createdId, `readBack failed for ${type}`);
          for (const ph of detail.batchExample.placeholders ?? []) {
            if (ph.kind === "relation") {
              const relName = ph.path.split("/").pop()!;
              assert.ok(
                readBack.outgoing?.some((edge) => edge.relationType === relName),
                `expected committed relation ${relName} on ${type}, got ${JSON.stringify(readBack.outgoing)}`,
              );
            } else if (ph.kind === "owner") {
              assert.ok(
                (readBack.outgoing?.length ?? 0) >= 1,
                `expected committed owner edge on ${type}, got ${JSON.stringify(readBack.outgoing)}`,
              );
            }
          }
        }

        // Negative case: transition referencing a state belonging to machineB while ownerId is machineA.
        const crossMachine = writeResultSchema.parse(
          await api.invoke("graph.write", {
            key: "matrix-neg-cross-machine",
            dryRun: true,
            writes: [
              {
                type: "transition",
                action: "create",
                input: {
                  name: "Cross-Machine Invalid",
                  ownerId: machineA,
                  requiredRelations: {
                    "transition-from": [stateA1],
                    "transition-to": [stateB1],
                  },
                },
              },
            ],
          }),
        );
        assert.equal(crossMachine.outcome, "rolled_back");
        assert.notEqual(crossMachine.valid, true, "cross-machine state reference must be rejected");

        // Native ADR: Graph.atomic dryRun preview followed by direct api.invoke("adr.create") + readback.
        mode = "cli";
        const adrDetail = typeDetailSchema.parse(await api.invoke("graph.types", { type: "adr" }));
        mode = "web";
        assert.ok(adrDetail.nativeExample, "ADR must expose nativeExample");
        const nativeAdrInput = { ...adrDetail.nativeExample.input, requestId: "matrix-native-adr-1" };
        await kernel.use(graph, async (g) => {
          const scope = { graphId: "contract-test-ws", subject: "contract-test-system", revision: "1" };
          const preview = await g.atomic!(
            scope,
            new AbortController().signal,
            () => api.invoke(adrDetail.nativeExample!.operation, nativeAdrInput),
            { key: "matrix-adr-preview", intent: "adr-preview", dryRun: true },
          );
          assert.equal(preview.outcome, "rolled_back");
          assert.equal(preview.preview, true);
        });
        const adrAfterPreview = (await api.invoke("adr.list", {})) as { items?: unknown[]; total?: number };
        assert.equal(adrAfterPreview.total ?? adrAfterPreview.items?.length ?? 0, 0, "ADR preview must not persist");

        const adrSaved = (await api.invoke(adrDetail.nativeExample.operation, nativeAdrInput)) as {
          outcome?: string;
          value?: { entity?: { id?: string } };
        };
        assert.equal(adrSaved.outcome, "committed", `native adr.create failed: ${JSON.stringify(adrSaved)}`);
        const adrId = adrSaved.value?.entity?.id;
        assert.ok(adrId, "native adr.create missing id");
        const adrRead = (await api.invoke("adr.get", { id: adrId })) as { entity?: { id?: string } };
        assert.equal(adrRead.entity?.id, adrId);
      });
    } finally {
      await kernel.stop();
    }
  },
);
