import { isJsonValue } from "../packages/contracts/object/src/index.ts";
import { jsonObject } from "../packages/contracts/ui/src/index.ts";
import type { ServiceToken } from "../packages/plugin-api/src/index.ts";
import { graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import assert from "node:assert/strict";
import { it } from "node:test";
import { graph, GRAPH_EVENTS, graphStorage, type Graph } from "../packages/contracts/graph/src/index.ts";
import { operations, type OperationContext } from "../packages/contracts/operations/src/index.ts";
import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createEntityAdr, entityAdr } from "../plugins/entity/adr/src/index.ts";
import { createEntityIdea, entityIdea } from "../plugins/entity/idea/src/index.ts";
import { createEntityOpenQuestion, entityOpenQuestion } from "../plugins/entity/open-question/src/index.ts";
import { createEntityResearch, entityResearch } from "../plugins/entity/research/src/index.ts";
import { createEntitySoftwareSystem, entitySoftwareSystem } from "../plugins/entity/software-system/src/index.ts";
import { buildCreateFields, buildPatch, parseEditSchema } from "../plugins/page/object/src/schema-edit.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { PRODUCT_MANAGEMENT_PRESET } from "../plugins/preset/product-management/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
import { createTestHost } from "./dev-workspace-graph.ts";

const defs = [
  ["idea", entityIdea, createEntityIdea],
  ["research", entityResearch, createEntityResearch],
  ["open-question", entityOpenQuestion, createEntityOpenQuestion],
  ["adr", entityAdr, createEntityAdr],
  ["software-system", entitySoftwareSystem, createEntitySoftwareSystem],
] as const;

function resolveScope(context: OperationContext) {
  return { graphId: context.workspaceId, revision: context.revision, subject: context.principal.id };
}

function wrapGraphPlugin(inner: Plugin, wrap: (base: Graph) => Graph): Plugin {
  return {
    ...inner,
    setup(ctx) {
      const wrappedCtx = {
        ...ctx,
        provide<T>(token: ServiceToken<T>, value: T, forConsumer?: Parameters<typeof ctx.provide<T>>[2]) {
          if (token === graph) return ctx.provide(graph, wrap(value as Graph));
          return ctx.provide(token, value, forConsumer);
        },
      };
      return inner.setup(wrappedCtx);
    },
  };
}

async function boot(wrapGraph?: (base: Graph) => Graph) {
  const storagePlugin = createMemoryGraphStorage();
  const baseGraphPlugin = createGraph();
  const graphPlugin = wrapGraph ? wrapGraphPlugin(baseGraphPlugin, wrapGraph) : baseGraphPlugin;
  const providers = defs.map(([prefix, token]) => ({ prefix, owner: prefix, token }));
  const perms = defs.flatMap(([p]) => [`${p}.read`, `${p}.write`]);
  const host = createTestHost("developer:alx-5655", "rnd-funnel", perms);
  const plugins = defs.map(([, , create]) => create({ resolveScope }));
  const kernel = createKernel({
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
    plugins: [
      storagePlugin,
      graphPlugin,
      ...plugins,
      createOperations({ validator: createContractValidator(), host, providers }),
    ],
    grants: {
      [storagePlugin.manifest.id]: { read: [], provide: [graphStorage] },
      [graphPlugin.manifest.id]: { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
      operations: { read: providers.map(({ token }) => token), provide: [operations] },
      ...Object.fromEntries(
        plugins.map((plugin) => [plugin.manifest.id, { read: [graph], provide: plugin.manifest.provides }]),
      ),
    },
  });
  await kernel.start();
  const call = <T>(name: string, input: GraphRow) =>
    kernel.use(operations, (api) => api.invoke(name, input)) as Promise<T>;
  return { kernel, call };
}

type Env = Awaited<ReturnType<typeof boot>>;

async function createOne(env: Env, prefix: string, input: GraphRow): Promise<string> {
  const res = await env.call<{ outcome: string; value: { entity: { id: string } } }>(`${prefix}.create`, {
    requestId: crypto.randomUUID(),
    ...input,
  });
  assert.equal(res.outcome, "committed");
  return res.value.entity.id;
}

async function linkOne(env: Env, prefix: string, relationType: string, fromId: string, toId: string): Promise<void> {
  await env.call(`${prefix}.relation.link`, { requestId: crypto.randomUUID(), relationType, fromId, toId });
}

async function seedResearch(env: Env) {
  const res1Id = await createOne(env, "research", {
    identifier: "RES-1",
    title: "Initial catalog scaling study",
    status: "completed",
    question: "How does catalog scale with root entities?",
    scope: "Catalog and relation registry",
    method: "Benchmark and schema review",
    findings: "Root entities need area grouping",
    sources: ["git:451ba650e2f6c02e393edcba07b729192187ce11"],
    researchedAt: "2026-12-28T13:00:00.000Z",
  });
  const res2Id = await createOne(env, "research", {
    identifier: "RES-2",
    title: "Updated catalog scaling study",
    status: "in-progress",
    question: "Does pagination hold under 10k nodes?",
  });
  return { res1Id, res2Id };
}

async function seedFunnel(env: Env) {
  const systemId = await createOne(env, "software-system", { name: "madarch", description: "Architecture platform" });
  const ideaId = await createOne(env, "idea", {
    identifier: "IDEA-1",
    title: "R&D funnel inside catalog",
    description: "Track raw ideas before ADRs",
    status: "new",
    sources: ["internal", "ADR-0007"],
    owner: "Alex",
  });
  const oqId = await createOne(env, "open-question", {
    identifier: "OQ-1",
    title: "How should research snapshots stay immutable?",
    context: "Need dated R&D evidence",
    status: "open",
  });
  const { res1Id, res2Id } = await seedResearch(env);
  const adrId = await createOne(env, "adr", {
    title: "Separate idea and research entities",
    status: "accepted",
    context: "R&D funnel approved",
    decision: "Add root idea and research plugins",
  });
  return { systemId, ideaId, oqId, res1Id, res2Id, adrId };
}

async function verifyRndFunnel(env: Env) {
  assert.equal((await env.call<{ kind: string }>("idea.schema", {})).kind, "doc.idea");
  assert.equal((await env.call<{ kind: string }>("research.schema", {})).kind, "doc.research");
  const { systemId, ideaId, oqId, res1Id, res2Id, adrId } = await seedFunnel(env);
  await env.call("idea.update", { requestId: crypto.randomUUID(), id: ideaId, patch: { status: "exploring" } });
  await assert.rejects(() =>
    env.call("idea.update", { requestId: crypto.randomUUID(), id: ideaId, patch: { status: "invalid" } }),
  );
  await assert.rejects(() =>
    env.call("research.update", { requestId: crypto.randomUUID(), id: res1Id, patch: { status: "invalid" } }),
  );
  await linkOne(env, "idea", "leads-to", ideaId, oqId);
  await linkOne(env, "idea", "partOf", ideaId, systemId);
  await linkOne(env, "research", "investigates", res1Id, ideaId);
  await linkOne(env, "research", "investigates", res1Id, oqId);
  await linkOne(env, "research", "supersedes", res2Id, res1Id);
  await linkOne(env, "research", "partOf", res1Id, systemId);
  await linkOne(env, "adr", "informs", adrId, res1Id);
  const ideaView = await env.call<{
    entity: { status: string; sources: string[] };
    outgoing: { relationType: string }[];
    incoming: { relationType: string }[];
  }>("idea.get", { id: ideaId });
  assert.equal(ideaView.entity.status, "exploring");
  assert.deepEqual(ideaView.entity.sources, ["internal", "ADR-0007"]);
  assert.deepEqual(ideaView.outgoing.map((r) => r.relationType).sort(), ["leads-to", "partOf"]);
  assert.deepEqual(
    ideaView.incoming.map((r) => r.relationType),
    ["investigates"],
  );
  const resView = await env.call<{
    entity: { status: string; researchedAt: string };
    outgoing: { relationType: string }[];
    incoming: { relationType: string }[];
  }>("research.get", { id: res1Id });
  assert.equal(resView.entity.status, "completed");
  assert.equal(resView.entity.researchedAt, "2026-12-28T13:00:00.000Z");
  assert.deepEqual(resView.outgoing.map((r) => r.relationType).sort(), ["investigates", "investigates", "partOf"]);
  assert.deepEqual(resView.incoming.map((r) => r.relationType).sort(), ["informs", "supersedes"]);
}

const COMPLETED_SNAPSHOT = {
  identifier: "RES-IMM",
  title: "Immutable snapshot study",
  status: "completed",
  question: "Can findings be changed after completion?",
  scope: "Server guards",
  method: "Runtime invariant test",
  findings: "Original frozen findings",
  sources: ["git:451ba650e2f6c02e393edcba07b729192187ce11"],
  researchedAt: "2026-12-28T13:00:00.000Z",
};

async function rejectIncompleteCompletedResearch(env: Env) {
  const base = { title: "Incomplete", status: "completed", question: "Q" };
  await assert.rejects(() =>
    createOne(env, "research", { ...base, identifier: "RES-NO-DATE", findings: "F", sources: ["git:deadbeef"] }),
  );
  await assert.rejects(() =>
    createOne(env, "research", {
      ...base,
      identifier: "RES-NO-SRC",
      findings: "F",
      sources: [],
      researchedAt: "2026-12-28T13:00:00.000Z",
    }),
  );
  await assert.rejects(() =>
    createOne(env, "research", {
      ...base,
      identifier: "RES-NO-FINDINGS",
      findings: "   ",
      sources: ["git:deadbeef"],
      researchedAt: "2026-12-28T13:00:00.000Z",
    }),
  );
}

async function rejectCompletedMutations(env: Env, oldId: string) {
  await assert.rejects(() =>
    env.call("research.update", { requestId: crypto.randomUUID(), id: oldId, patch: { findings: "Tampered" } }),
  );
  await assert.rejects(() =>
    env.call("research.update", { requestId: crypto.randomUUID(), id: oldId, patch: { status: "in-progress" } }),
  );
  await assert.rejects(() =>
    env.call("research.upsert", { requestId: crypto.randomUUID(), ...COMPLETED_SNAPSHOT, findings: "Tampered" }),
  );
  await assert.rejects(() =>
    env.call("research.upsert-batch", {
      requestId: crypto.randomUUID(),
      items: [{ ...COMPLETED_SNAPSHOT, findings: "Tampered" }],
    }),
  );
}

async function verifySupersedeFlow(env: Env, oldId: string) {
  const same = await env.call<{ outcome: string; value: { unchanged: boolean } }>("research.upsert", {
    requestId: crypto.randomUUID(),
    ...COMPLETED_SNAPSHOT,
  });
  assert.equal(same.outcome, "committed");
  assert.equal(same.value.unchanged, true);
  const nextId = await createOne(env, "research", {
    identifier: "RES-IMM-2",
    title: "Follow-up snapshot study",
    status: "completed",
    question: "Updated benchmark after scaling change",
    findings: "New verified findings",
    sources: ["git:63238ecad"],
    researchedAt: "2026-12-28T14:00:00.000Z",
  });
  await linkOne(env, "research", "supersedes", nextId, oldId);
  await env.call("research.update", { requestId: crypto.randomUUID(), id: oldId, patch: { status: "superseded" } });
  await assert.rejects(() =>
    env.call("research.update", { requestId: crypto.randomUUID(), id: oldId, patch: { status: "completed" } }),
  );
  await assert.rejects(() =>
    env.call("research.update", { requestId: crypto.randomUUID(), id: oldId, patch: { findings: "Still frozen" } }),
  );
}

async function rejectIncompleteSupersededResearch(env: Env) {
  await assert.rejects(() =>
    createOne(env, "research", {
      identifier: "RES-SUP-DIRECT",
      title: "Direct superseded without snapshot",
      status: "superseded",
      question: "Should fail without findings/sources/researchedAt",
    }),
  );
  const plannedId = await createOne(env, "research", {
    identifier: "RES-PLAN-SUP",
    title: "Planned without snapshot",
    status: "planned",
    question: "Should not transition straight to superseded without snapshot",
  });
  await assert.rejects(() =>
    env.call("research.update", { requestId: crypto.randomUUID(), id: plannedId, patch: { status: "superseded" } }),
  );
}

async function verifySnapshotImmutability(env: Env) {
  await rejectIncompleteCompletedResearch(env);
  await rejectIncompleteSupersededResearch(env);
  const oldId = await createOne(env, "research", COMPLETED_SNAPSHOT);
  await rejectCompletedMutations(env, oldId);
  await verifySupersedeFlow(env, oldId);
}

void it("supports idea and research R&D funnel entities, statuses, and symmetric relations", async () => {
  const env = await boot();
  try {
    await verifyRndFunnel(env);
    const rndArea = PRODUCT_MANAGEMENT_PRESET.views.catalog.areas.find((a) => a.id === "rnd");
    assert.deepEqual(rndArea?.sections.rnd, [
      "idea.list",
      "research.list",
      "adr.list",
      "hypothesis.list",
      "risk.list",
      "technical-debt.list",
    ]);
  } finally {
    await env.kernel.stop();
  }
});

void it("enforces dated immutable snapshots for completed and superseded research", async () => {
  const env = await boot();
  try {
    await verifySnapshotImmutability(env);
  } finally {
    await env.kernel.stop();
  }
});

async function verifyCommaSourceCreateAndDraftEdit(env: Env) {
  const rawSchema = await env.call("research.schema", {});
  const editSchema = parseEditSchema(jsonObject(isJsonValue(rawSchema) ? rawSchema : undefined) ?? {});
  assert.equal(editSchema.fields.find((f) => f.name === "sources")?.kind, "list");

  const commaUrl = "https://example.com/report?range=1,2";
  const createFields = buildCreateFields(editSchema, {
    identifier: "RES-UI-1",
    title: "UI created snapshot",
    status: "completed",
    question: "Does schema-edit preserve commas in a source URL?",
    findings: "Yes",
    sources: commaUrl,
    researchedAt: "2026-12-28T17:00:00.000Z",
  });
  assert.deepEqual(createFields.sources, [commaUrl]);
  const createdId = await createOne(env, "research", graphRow.parse(createFields));
  const created = await env.call<{ entity: { sources: string[] } }>("research.get", { id: createdId });
  assert.deepEqual(created.entity.sources, [commaUrl]);

  const draftId = await createOne(env, "research", {
    identifier: "RES-UI-DRAFT",
    title: "Draft with comma URL",
    status: "planned",
    question: "Can we add a second source without splitting the first URL?",
    sources: [commaUrl],
  });
  const draftEntity = await env.call<{ entity: GraphRow }>("research.get", { id: draftId });
  const patch = buildPatch(editSchema, draftEntity.entity, { sources: `${commaUrl}\ninternal:ADR-0007` });
  assert.deepEqual(patch.sources, [commaUrl, "internal:ADR-0007"]);
  await env.call("research.update", { requestId: crypto.randomUUID(), id: draftId, patch: graphRow.parse(patch) });
  const updated = await env.call<{ entity: { sources: string[] } }>("research.get", { id: draftId });
  assert.deepEqual(updated.entity.sources, [commaUrl, "internal:ADR-0007"]);
}

void it("serializes text-list fields preserving commas inside elements", async () => {
  const env = await boot();
  try {
    await verifyCommaSourceCreateAndDraftEdit(env);
  } finally {
    await env.kernel.stop();
  }
});

const isCompletedWrite = (changes: Parameters<Graph["apply"]>[2]): boolean =>
  changes.some((c) => c.kind === "node" && graphRow.safeParse(c.value).data?.status === "completed");

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function createOrderedRaceBarrier() {
  let active = false;
  let reads = 0;
  let bothRead = deferred();
  let committed = deferred();
  const reset = () => {
    active = true;
    reads = 0;
    bothRead = deferred();
    committed = deferred();
  };
  const wrap = (base: Graph): Graph => ({
    ...base,
    read: async (...args) => {
      const result = await base.read(...args);
      if (!active) return result;
      if (++reads >= 2) bothRead.resolve();
      await bothRead.promise;
      return result;
    },
    apply: async (...args) => {
      if (!active) return base.apply(...args);
      if (isCompletedWrite(args[2])) {
        const result = await base.apply(...args);
        active = false;
        committed.resolve();
        return result;
      }
      await committed.promise;
      return base.apply(...args);
    },
  });
  return { reset, wrap };
}

type RaceBarrier = ReturnType<typeof createOrderedRaceBarrier>;

async function verifyConcurrentUpdateRace(env: Env, barrier: RaceBarrier) {
  const id = await createOne(env, "research", {
    identifier: "RES-RACE-1",
    title: "Concurrent write test",
    status: "planned",
    question: "Can a stale write overwrite a completed snapshot?",
  });
  barrier.reset();
  const [first, second] = await Promise.all([
    env.call<{ outcome: string }>("research.update", {
      requestId: crypto.randomUUID(),
      id,
      patch: {
        status: "completed",
        findings: "Finalized finding",
        sources: ["https://example.com/final?range=1,2"],
        researchedAt: "2026-12-28T18:00:00.000Z",
      },
    }),
    env.call<{ outcome: string; conflict?: string }>("research.update", {
      requestId: crypto.randomUUID(),
      id,
      patch: { findings: "Stale overwritten finding" },
    }),
  ]);
  assert.equal(first.outcome, "committed");
  assert.equal(second.outcome, "rolled_back");
  assert.equal(second.conflict, "version");
  const after = await env.call<{ entity: { status: string; findings: string } }>("research.get", { id });
  assert.equal(after.entity.status, "completed");
  assert.equal(after.entity.findings, "Finalized finding");
}

async function verifyConcurrentUpsertRace(env: Env, barrier: RaceBarrier) {
  const id = await createOne(env, "research", {
    identifier: "RES-RACE-2",
    title: "Concurrent upsert test",
    status: "planned",
    question: "Can a stale upsert overwrite a completed snapshot?",
  });
  barrier.reset();
  const [first, second] = await Promise.all([
    env.call<{ outcome: string }>("research.upsert", {
      requestId: crypto.randomUUID(),
      identifier: "RES-RACE-2",
      title: "Concurrent upsert test",
      status: "completed",
      question: "Can a stale upsert overwrite a completed snapshot?",
      findings: "Committed snapshot",
      sources: ["git:f1dd70ef6"],
      researchedAt: "2026-12-28T18:05:00.000Z",
    }),
    env.call<{ outcome: string; conflict?: string }>("research.upsert", {
      requestId: crypto.randomUUID(),
      identifier: "RES-RACE-2",
      title: "Concurrent upsert test",
      status: "planned",
      question: "Can a stale upsert overwrite a completed snapshot?",
      findings: "Stale upsert finding",
    }),
  ]);
  assert.equal(first.outcome, "committed");
  assert.equal(second.outcome, "rolled_back");
  assert.equal(second.conflict, "version");
  const after = await env.call<{ entity: { status: string; findings: string } }>("research.get", { id });
  assert.equal(after.entity.status, "completed");
  assert.equal(after.entity.findings, "Committed snapshot");
}

async function verifyConcurrentCreateUpsertRace(env: Env, barrier: RaceBarrier) {
  barrier.reset();
  const [first, second] = await Promise.all([
    env.call<{ outcome: string; value?: { entity: { id: string } } }>("research.upsert", {
      requestId: crypto.randomUUID(),
      identifier: "RES-RACE-CREATE",
      title: "Concurrent create upsert test",
      status: "completed",
      question: "Can a concurrent planned upsert overwrite the first completed snapshot?",
      findings: "First committed snapshot",
      sources: ["https://example.com/first?range=1,2"],
      researchedAt: "2026-12-28T18:10:00.000Z",
    }),
    env.call<{ outcome: string; conflict?: string }>("research.upsert", {
      requestId: crypto.randomUUID(),
      identifier: "RES-RACE-CREATE",
      title: "Concurrent create upsert test",
      status: "planned",
      question: "Can a concurrent planned upsert overwrite the first completed snapshot?",
      findings: "Stale planned overwrite",
    }),
  ]);
  assert.equal(first.outcome, "committed");
  assert.equal(second.outcome, "rolled_back");
  assert.equal(second.conflict, "version");
  const id = first.value?.entity.id;
  assert.ok(id);
  const after = await env.call<{ entity: { status: string; findings: string; sources: string[] } }>("research.get", {
    id,
  });
  assert.equal(after.entity.status, "completed");
  assert.equal(after.entity.findings, "First committed snapshot");
  assert.deepEqual(after.entity.sources, ["https://example.com/first?range=1,2"]);
}

void it("rejects stale concurrent update and upsert after research snapshot completes", async () => {
  const barrier = createOrderedRaceBarrier();
  const env = await boot(barrier.wrap);
  try {
    await verifyConcurrentUpdateRace(env, barrier);
    await verifyConcurrentUpsertRace(env, barrier);
    await verifyConcurrentCreateUpsertRace(env, barrier);
  } finally {
    await env.kernel.stop();
  }
});
