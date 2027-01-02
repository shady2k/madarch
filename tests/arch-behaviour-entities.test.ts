import { z } from "zod";
import {
  defineEntityTestOperation,
  entityTestOperations,
  type EntityCall,
} from "../test-support/entity-test-operations.ts";
import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import assert from "node:assert/strict";
import { it } from "node:test";
import { graph, graphRow, graphStorage, GRAPH_EVENTS, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import { operations, type OperationContext } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createEntityExternalSystem, entityExternalSystem } from "../plugins/entity/external-system/src/index.ts";
import { createEntityRuntimeScenario, entityRuntimeScenario } from "../plugins/entity/runtime-scenario/src/index.ts";
import { createEntityScenarioStep, entityScenarioStep } from "../plugins/entity/scenario-step/src/index.ts";
import { createEntityState, entityState } from "../plugins/entity/state/src/index.ts";
import { createEntityStateEvent, entityStateEvent } from "../plugins/entity/state-event/src/index.ts";
import { createEntityStateMachine, entityStateMachine } from "../plugins/entity/state-machine/src/index.ts";
import { createEntityTechnology, entityTechnology } from "../plugins/entity/technology/src/index.ts";
import { createEntityTransition, entityTransition } from "../plugins/entity/transition/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createTestHost } from "./dev-workspace-graph.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";

type Entry = readonly [
  prefix: string,
  token: typeof entityStateMachine,
  create: typeof createEntityStateMachine,
  sample: GraphRow,
  ownerPrefix?: string,
];
const outcomeReply = z.object({ outcome: z.string() });
const edgeList = z.object({ outgoing: z.array(z.object({ relationType: z.string(), toId: z.string() })) });
const entityOps = (prefix: string) => ({
  ...entityTestOperations(prefix),
  create: defineEntityTestOperation(
    `${prefix}.create`,
    outcomeReply.extend({ value: z.object({ entity: z.object({ id: z.string() }) }).optional() }),
  ),
  get: defineEntityTestOperation(`${prefix}.get`, edgeList),
  unlink: defineEntityTestOperation(`${prefix}.relation.unlink`, graphRow),
});
const transition = {
  ...entityOps("transition"),
  batch: defineEntityTestOperation("transition.upsert-batch", outcomeReply),
  upsert: defineEntityTestOperation("transition.upsert", outcomeReply),
};
const stateEventSchema = defineEntityTestOperation(
  "state-event.schema",
  z.object({
    catalogId: z.string(),
    kind: z.string(),
    locales: z.object({ en: z.record(z.string(), z.string()), ru: z.record(z.string(), z.string()) }),
  }),
);

const PLUGINS: readonly Entry[] = [
  ["state-machine", entityStateMachine, createEntityStateMachine, { name: "TaskLifeCycle", lifecycle_of: "task" }],
  [
    "state",
    entityState,
    createEntityState,
    { name: "open", stateLabel: "Open", initial: true, final: false },
    "state-machine",
  ],
  ["transition", entityTransition, createEntityTransition, { name: "open->closed", guard: "ready" }, "state-machine"],
  ["state-event", entityStateEvent, createEntityStateEvent, { name: "close", description: "Close the item" }],
  ["runtime-scenario", entityRuntimeScenario, createEntityRuntimeScenario, { name: "CreateOrder", trigger: "POST" }],
  [
    "scenario-step",
    entityScenarioStep,
    createEntityScenarioStep,
    { name: "validate", order: 1, stepMessage: "validate()", asynchronous: false },
    "runtime-scenario",
  ],
  ["external-system", entityExternalSystem, createEntityExternalSystem, { name: "PaymentProvider" }],
  ["technology", entityTechnology, createEntityTechnology, { name: "PostgreSQL", techVersion: "16" }],
];

const BY_PREFIX = new Map(PLUGINS.map((entry) => [entry[0], entry]));
const scope = (ctx: OperationContext) => ({
  graphId: ctx.workspaceId,
  revision: ctx.revision,
  subject: ctx.principal.id,
});

function requireEntry(prefix: string): Entry {
  const entry = BY_PREFIX.get(prefix);
  assert.ok(entry, `Missing entry: ${prefix}`);
  return entry;
}

async function bootSubset(entries: readonly Entry[]) {
  const entityPlugins = entries.map(([, , fn]) => fn({ resolveScope: scope }));
  const providers = entries.map(([prefix, token]) => ({ prefix, owner: prefix, token }));
  const perms = entries.flatMap(([p]) => [`${p}.read`, `${p}.write`]);
  const host = createTestHost("owner:arch-behaviour", "arch-behaviour", perms);
  const grants = {
    "graph-storage-memory": { read: [], provide: [graphStorage] },
    "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
    operations: { read: providers.map((p) => p.token), provide: [operations] },
    ...Object.fromEntries(
      entityPlugins.map(({ manifest }) => [manifest.id, { read: [graph], provide: manifest.provides }]),
    ),
  };
  const kernel = createKernel({
    plugins: [
      createMemoryGraphStorage(),
      createGraph(),
      ...entityPlugins,
      createOperations({ validator: createContractValidator(), host, providers }),
    ],
    grants,
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
  });
  await kernel.start();
  const call: EntityCall = (operation, input) => kernel.use(operations, (api) => operation.call(api, input));
  return { kernel, call };
}

async function createEntity(call: EntityCall, prefix: string, fields: GraphRow, requestId: string) {
  const res = await call(entityOps(prefix).create, {
    requestId,
    ...fields,
  });
  assert.equal(res.outcome, "committed");
  assert.ok(res.value);
  return res.value.entity.id;
}

async function verifyIsolated(entry: Entry): Promise<void> {
  const [prefix, , , sample, ownerPrefix] = entry;
  const dependencies = ownerPrefix ? [requireEntry(ownerPrefix)] : [];
  if (prefix === "transition") dependencies.push(requireEntry("state"));
  const env = await bootSubset([...dependencies, entry]);
  try {
    const schema = await env.call(entityOps(prefix).schema, {});
    assert.equal(schema.entityType, prefix);
    assert.ok(schema.locales.en["title"] && schema.locales.ru["title"]);
    let owner: { ownerId: string } | undefined;
    if (ownerPrefix) {
      await assert.rejects(() => createEntity(env.call, prefix, sample, `iso-no-owner-${prefix}`));
      owner = {
        ownerId: await createEntity(env.call, ownerPrefix, requireEntry(ownerPrefix)[3], `iso-owner-${prefix}`),
      };
    }
    const requiredRelations =
      prefix === "transition"
        ? transitionTargets(await createEntity(env.call, "state", { name: "open", ...owner }, "iso-endpoint"))
        : undefined;
    const id = await createEntity(
      env.call,
      prefix,
      {
        ...sample,
        ...owner,
        ...(requiredRelations && { requiredRelations }),
      },
      `iso-${prefix}`,
    );
    const listed = await env.call(entityOps(prefix).list, {});
    assert.equal(listed.items.length, 1);
    assert.equal(listed.items[0]?.id, id);
  } finally {
    await env.kernel.stop();
  }
}

const transitionTargets = (from: string, to = from) => ({ "transition-from": [from], "transition-to": [to] });

async function verifyTransitionBatch(call: EntityCall, row: GraphRow, toId: string, requestId: string) {
  const batch = await call(transition.batch, {
    requestId,
    items: [{ ...row, requiredRelations: transitionTargets(toId) }],
    progress: { runId: "fixture", producerId: "fixture", processed: 1, total: 1 },
  });
  assert.equal(batch.outcome, "committed");
}

async function verifyEndpointWrites(
  call: EntityCall,
  nextId: (tag: string) => string,
  row: GraphRow,
  trId: string,
  fromId: string,
  toId: string,
) {
  const read = () => call(transition.get, { id: trId });
  const endpoints = async () =>
    Object.fromEntries(
      (await read()).outgoing
        .filter((e) => e.relationType === "transition-from" || e.relationType === "transition-to")
        .map((e) => [e.relationType, [e.toId]]),
    );
  assert.deepEqual(await endpoints(), transitionTargets(fromId, toId));
  for (const prefix of ["transition", "state"]) {
    await assert.rejects(
      () =>
        call(entityOps(prefix).unlink, {
          requestId: nextId("unlink"),
          relationType: "transition-from",
          fromId: trId,
          toId: fromId,
        }),
      /must be set through create\/upsert/,
    );
  }
  const upsert = (requiredRelations: ReturnType<typeof transitionTargets>) =>
    call(transition.upsert, { ...row, requestId: nextId("upsert"), requiredRelations });
  const choices = [transitionTargets(toId, fromId), transitionTargets(fromId, toId)];
  await upsert(transitionTargets(fromId));
  const results = await Promise.all(choices.map(upsert));
  assert.ok(results.every((r) => r.outcome === "committed"));
  const final = await endpoints();
  assert.ok(choices.some((choice) => Object.entries(choice).every(([key, ids]) => final[key]?.[0] === ids[0])));
  await verifyTransitionBatch(call, row, toId, nextId("batch"));
  assert.deepEqual(await endpoints(), transitionTargets(toId));
}

async function verifyStateMachineLinks(call: EntityCall, nextId: (tag: string) => string): Promise<void> {
  const link = (p: string, relationType: string, fromId: string, toId: string) =>
    call(entityOps(p).link, { requestId: nextId("l"), relationType, fromId, toId, evidence: "test" });
  const smId = await createEntity(call, "state-machine", { name: "TaskLifeCycle" }, nextId("sm"));
  const fromId = await createEntity(call, "state", { name: "open", ownerId: smId, initial: true }, nextId("st"));
  const toId = await createEntity(call, "state", { name: "closed", ownerId: smId, final: true }, nextId("st"));
  const evId = await createEntity(call, "state-event", { name: "close" }, nextId("sev"));
  const row = { name: "open->closed", guard: "ready", ownerId: smId };
  const foreignOwner = await createEntity(call, "state-machine", { name: "Other" }, nextId("sm"));
  const foreign = await createEntity(call, "state", { name: "open", ownerId: foreignOwner }, nextId("st"));
  for (const invalid of [
    row,
    { ...row, requiredRelations: { "transition-from": [fromId] } },
    { ...row, requiredRelations: transitionTargets(evId, toId) },
    { ...row, requiredRelations: { ...transitionTargets(fromId, toId), "transition-to": [fromId, toId] } },
    { ...row, requiredRelations: transitionTargets(fromId, foreign) },
  ])
    await assert.rejects(() => createEntity(call, "transition", invalid, nextId("invalid")));
  assert.equal((await call(transition.list, {})).total, 0);
  const trId = await createEntity(
    call,
    "transition",
    { ...row, requiredRelations: transitionTargets(fromId, toId) },
    nextId("tr"),
  );
  await verifyEndpointWrites(call, nextId, row, trId, fromId, toId);
  await link("transition", "transition-event", trId, evId);
  await assert.rejects(() => link("state-machine", "state-belongs-to-machine", fromId, smId));
  await assert.rejects(() => link("transition", "transition-machine", trId, smId));
  await assert.rejects(() => link("transition", "transition-from", fromId, trId));
  const trView = await call(transition.get, { id: trId });
  assert.deepEqual(trView.outgoing.map((e) => e.relationType).sort(), [
    "transition-event",
    "transition-from",
    "transition-machine",
    "transition-to",
  ]);
}

async function verifyScenarioAndCatalogLinks(call: EntityCall, nextId: (tag: string) => string): Promise<void> {
  const link = (p: string, relationType: string, fromId: string, toId: string) =>
    call(entityOps(p).link, { requestId: nextId("l"), relationType, fromId, toId, evidence: "test" });
  const rsId = await createEntity(call, "runtime-scenario", { name: "Checkout" }, nextId("rs"));
  const stepId = await createEntity(
    call,
    "scenario-step",
    { name: "charge", order: 1, stepMessage: "charge()", asynchronous: false, ownerId: rsId },
    nextId("step"),
  );
  await assert.rejects(() => link("runtime-scenario", "scenario-step-scenario", stepId, rsId));
  const stepView = await call(entityOps("scenario-step").get, { id: stepId });
  assert.deepEqual(
    stepView.outgoing.map((e) => [e.relationType, e.toId]),
    [["scenario-step-scenario", rsId]],
  );
  const extA = await createEntity(call, "external-system", { name: "Gateway" }, nextId("ext"));
  const extB = await createEntity(call, "external-system", { name: "Ledger" }, nextId("ext"));
  await link("external-system", "c4.uses", extA, extB);
  const techA = await createEntity(call, "technology", { name: "Bun", techVersion: "1.4" }, nextId("tech"));
  const techB = await createEntity(call, "technology", { name: "SQLite" }, nextId("tech"));
  await link("technology", "dependsOn", techA, techB);
  const extView = await call(entityOps("external-system").get, { id: extA });
  assert.deepEqual(
    extView.outgoing.map((e) => [e.relationType, e.toId]),
    [["c4.uses", extB]],
  );
  const techView = await call(entityOps("technology").get, { id: techA });
  assert.deepEqual(
    techView.outgoing.map((e) => [e.relationType, e.toId]),
    [["dependsOn", techB]],
  );
}

void it("boots each of the 8 architecture and behaviour entity plugins in isolation", async () => {
  for (const entry of PLUGINS) await verifyIsolated(entry);
  const env = await bootSubset(PLUGINS);
  try {
    for (const [prefix] of PLUGINS) {
      const schema = await env.call(entityOps(prefix).schema, {});
      assert.equal(schema.idPrefix, undefined);
    }
  } finally {
    await env.kernel.stop();
  }
});

void it("uses unambiguous en/ru labels for state-event", async () => {
  const env = await bootSubset([requireEntry("state-event")]);
  try {
    const schema = await env.call(stateEventSchema, {});
    assert.equal(schema.catalogId, "uml.event");
    assert.equal(schema.kind, "uml.event");
    assert.equal(schema.locales.en["title"], "State event");
    assert.equal(schema.locales.en["menu"], "State events");
    assert.equal(schema.locales.ru["title"], "Событие перехода");
    assert.equal(schema.locales.ru["menu"], "События переходов");
  } finally {
    await env.kernel.stop();
  }
});

void it("links state machine, states, transitions, events, scenarios, external systems, and technologies", async () => {
  const env = await bootSubset(PLUGINS);
  let seq = 0;
  const nextId = (tag: string) => `${tag}-${String(++seq)}`;
  try {
    await verifyStateMachineLinks(env.call, nextId);
    await verifyScenarioAndCatalogLinks(env.call, nextId);
  } finally {
    await env.kernel.stop();
  }
});
