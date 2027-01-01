import { graphRow } from "../packages/contracts/graph/src/index.ts";
import { defineEntityTestOperation } from "../test-support/entity-test-operations.ts";
import { type GraphRow } from "../packages/contracts/graph/src/index.ts";
import { entityRegressionCalls, entityRegressionOps } from "../test-support/entity-regression-operations.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import assert from "node:assert/strict";
import { it } from "node:test";
import { graph } from "../packages/contracts/graph/src/index.ts";
import { operations, type OperationContext } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createEntityAdr, entityAdr } from "../plugins/entity/adr/src/index.ts";
import { createEntityComponent, entityComponent } from "../plugins/entity/component/src/index.ts";
import { createEntityDeployment, entityDeployment } from "../plugins/entity/deployment/src/index.ts";
import { schema as deploymentSchema } from "../plugins/entity/deployment/src/schema.ts";
import { createEntityDocument, entityDocument } from "../plugins/entity/document/src/index.ts";
import { schema as documentSchema } from "../plugins/entity/document/src/schema.ts";
import { createEntityEnvironment, entityEnvironment } from "../plugins/entity/environment/src/index.ts";
import { schema as environmentSchema } from "../plugins/entity/environment/src/schema.ts";
import { createEntityGlossaryTerm, entityGlossaryTerm } from "../plugins/entity/glossary-term/src/index.ts";
import { schema as glossarySchema } from "../plugins/entity/glossary-term/src/schema.ts";
import { createEntityHost, entityHost } from "../plugins/entity/host/src/index.ts";
import { schema as hostSchema } from "../plugins/entity/host/src/schema.ts";
import { createEntityPerson, entityPerson } from "../plugins/entity/person/src/index.ts";
import { schema as personSchema } from "../plugins/entity/person/src/schema.ts";
import { createEntityRequirement, entityRequirement } from "../plugins/entity/requirement/src/index.ts";
import { createEntityService, entityService } from "../plugins/entity/service/src/index.ts";
import { createEntityTask, entityTask } from "../plugins/entity/task/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraph, createTestHost } from "./dev-workspace-graph.ts";

const newPlugins = [
  ["glossary-term", entityGlossaryTerm, createEntityGlossaryTerm],
  ["person", entityPerson, createEntityPerson],
  ["document", entityDocument, createEntityDocument],
  ["environment", entityEnvironment, createEntityEnvironment],
  ["deployment", entityDeployment, createEntityDeployment],
  ["host", entityHost, createEntityHost],
] as const;
const allPlugins = [
  ...newPlugins,
  ["requirement", entityRequirement, createEntityRequirement],
  ["service", entityService, createEntityService],
  ["component", entityComponent, createEntityComponent],
  ["task", entityTask, createEntityTask],
  ["adr", entityAdr, createEntityAdr],
] as const;
const newSchemas = [glossarySchema, personSchema, documentSchema, environmentSchema, deploymentSchema, hostSchema];

const scope = (ctx: OperationContext) => ({
  graphId: ctx.workspaceId,
  revision: ctx.revision,
  subject: ctx.principal.id,
});

const schemaReply = (name: string) => defineEntityTestOperation(name, graphRow);

async function boot(harness = createMemoryGraph(), skip?: string) {
  const enabled = allPlugins.filter(([p]) => p !== skip);
  const providers = enabled.map(([prefix, token]) => ({ prefix, owner: prefix, token }));
  const perms = enabled.flatMap(([p]) => [`${p}.read`, `${p}.write`]);
  const host = createTestHost("owner:test", "product-entities", perms);
  const grants = {
    "memory-graph": { read: [], provide: [graph] },
    operations: { read: providers.map((p) => p.token), provide: [operations] },
    ...Object.fromEntries(providers.map((p) => [`system.entity.${p.prefix}`, { read: [graph], provide: [p.token] }])),
  };
  const plugins = [
    harness.plugin,
    ...enabled.map(([, , fn]) => fn({ resolveScope: scope })),
    createOperations({ validator: createContractValidator(), host, providers }),
  ];
  const kernel = createKernel({ plugins, grants });
  await kernel.start();
  const call = entityRegressionCalls(kernel);
  let seq = 0;
  const create = async (p: string, fields: object) => {
    const res = await call(entityRegressionOps.create(`${p}.create`), {
      requestId: `c-${String(++seq)}`,
      ...fields,
    });
    assert.equal(res.outcome, "committed");
    return res.value.entity.id;
  };
  const link = (p: string, relationType: string, fromId: string, toId: string) =>
    call(entityRegressionOps.discard(`${p}.relation.link`), {
      requestId: `l-${String(++seq)}`,
      relationType,
      fromId,
      toId,
      evidence: "test",
    });
  return { kernel, call, create, link };
}

type Env = Awaited<ReturnType<typeof boot>>;

async function seedCore(env: Env) {
  const req = await env.create("requirement", { identifier: "REQ-1", statement: "Unique terms" });
  const svc = await env.create("service", { name: "madarch-api" });
  const comp = await env.create("component", { title: "Web", componentKind: "plugin", ownerId: svc });
  const task = await env.create("task", { id: "tsk-1", title: "Entities" });
  const adr = await env.create("adr", { id: "adr-1", title: "Layout", context: "Split", decision: "Plugins" });
  const term = await env.create("glossary-term", {
    identifier: "t-graph",
    name: "Graph",
    synonyms: ["kg"],
    definition: "Node store",
    status: "active",
    context: "core",
  });
  const person = await env.create("person", {
    uid: "shady2k",
    name: "Alexander",
    role: "owner",
    handle: "@shady2k",
    contacts: ["matrix:@owner"],
    responsibility: "platform",
  });
  const doc = await env.create("document", {
    identifier: "rb-1",
    kind: "runbook",
    title: "Stand",
    content: "# Stand",
    commands: ["bun run check"],
    sourceRef: "53e09a8",
    verifiedAt: "2026-12-20T00:00:00Z",
  });
  return { req, svc, comp, task, adr, term, person, doc };
}

async function seedAll(env: Env) {
  const c = await seedCore(env);
  const host = await env.create("host", { name: "vm-agents", kind: "vm", address: "192.168.0.25", role: "stand" });
  const staging = await env.create("environment", { name: "stand", url: "http://192.168.0.25:7823", type: "staging" });
  const prod = await env.create("environment", { name: "prod", url: "https://example.org", type: "prod" });
  const deployedAt = "2026-12-20T00:10:00Z";
  const deploy = await env.create("deployment", {
    releaseVersion: "v0.1.0",
    commitSha: "53e09a8",
    deployedAt,
    ownerId: staging,
    authorId: c.person,
    status: "succeeded",
    checkResult: "health ok",
  });
  assert.notEqual(deploy, await env.create("deployment", { releaseVersion: "v0.1.0", deployedAt, ownerId: prod }));
  const edges = [
    ["glossary-term", "defines", c.term, c.doc],
    ["glossary-term", "defines", c.term, c.req],
    ["glossary-term", "describes", c.term, c.comp],
    ["person", "executes", c.person, c.task],
    ["person", "authored", c.person, c.adr],
    ["person", "owns", c.person, c.comp],
    ["person", "owns", c.person, c.svc],
    ["person", "owns", c.person, deploy],
    ["deployment", "authoredBy", deploy, c.person],
    ["environment", "hostedOn", staging, host],
  ] as const;
  await Promise.all(edges.map(([p, rel, from, to]) => env.link(p, rel, from, to)));
  return { ...c, host, staging, deploy };
}

const checks = [
  ["glossary-term", "term", "document", "doc", "defines", "incoming"],
  ["person", "person", "deployment", "deploy", "authoredBy", "outgoing"],
  ["document", "doc", "glossary-term", "term", "defines", "outgoing"],
  ["environment", "staging", "deployment", "deploy", "deployedTo", "outgoing"],
  ["deployment", "deploy", "person", "person", "authoredBy", "incoming"],
  ["host", "host", "environment", "staging", "hostedOn", "outgoing"],
] as const;

async function assertDisabled(
  harness: ReturnType<typeof createMemoryGraph>,
  ids: Awaited<ReturnType<typeof seedAll>>,
  c: (typeof checks)[number],
) {
  const [prefix, key, peer, peerKey, rel, side] = c;
  const env = await boot(harness, prefix);
  try {
    const descriptors = await env.kernel.use(operations, (api) => api.describeAll?.() ?? []);
    const ops = descriptors.map(({ name }) => name);
    assert.ok(!descriptors.some(({ owner }) => owner === prefix));
    for (const [other] of newPlugins)
      if (other !== prefix) assert.ok(ops.includes(entityRegressionOps.detail(`${other}.get`).name));
    const view = await env.call(entityRegressionOps.detail(`${peer}.get`), { id: ids[peerKey] });
    assert.ok(view[side].some((e) => e.relationType === rel && (e.fromId === ids[key] || e.toId === ids[key])));
  } finally {
    await env.kernel.stop();
  }
}

void it("exposes one glossary term type with doc.term alias", () => {
  assert.equal(newSchemas.length, 6);
  assert.deepEqual([glossarySchema.catalogId, glossarySchema.kind], ["local.glossary-term", "doc.term"]);
});

void it("validates enum values, immutable keys, timestamps, and deployment owners", async () => {
  const env = await boot();
  try {
    const term = await env.create("glossary-term", { identifier: "t1", name: "T", definition: "D", status: "active" });
    await env.call(entityRegressionOps.discard("glossary-term.update"), {
      requestId: "u1",
      id: term,
      patch: { status: "deprecated" },
    });
    const doc = await env.create("document", { identifier: "d3", kind: "overview", title: "O", content: "# O" });
    const bad: Array<[string, GraphRow]> = [
      ["glossary-term.update", { requestId: "u2", id: term, patch: { identifier: "x" } }],
      ["glossary-term.create", { requestId: "b1", identifier: "t2", name: "Bad", definition: "D", status: "draft" }],
      ["glossary-term.create", { requestId: "b2", identifier: "t3", name: "No", definition: "D" }],
      ["document.create", { requestId: "b3", identifier: "d1", kind: "spec", title: "S", content: "c" }],
      [
        "document.create",
        { requestId: "b4", identifier: "d2", kind: "note", title: "N", content: "c", verifiedAt: "bad" },
      ],
      ["environment.create", { requestId: "b5", name: "dev", type: "dev" }],
      [
        "deployment.create",
        { requestId: "b6", releaseVersion: "v1", deployedAt: "2026-12-20T00:00:00Z", ownerId: doc },
      ],
    ];
    for (const [op, input] of bad) await assert.rejects(() => env.call(entityRegressionOps.discard(op), input));
  } finally {
    await env.kernel.stop();
  }
});

void it("links all product layers and survives disabling each plugin independently", async () => {
  const harness = createMemoryGraph();
  const initial = await boot(harness);
  let ids: Awaited<ReturnType<typeof seedAll>>;
  try {
    ids = await seedAll(initial);
    const s = await initial.call(schemaReply("glossary-term.schema"), {});
    assert.deepEqual([s.catalogId, s.kind], ["local.glossary-term", "doc.term"]);
    const v = await initial.call(entityRegressionOps.detail("glossary-term.get"), { id: ids.term });
    assert.deepEqual([v.entity["status"], v.outgoing.length], ["active", 3]);
    const d = await initial.call(entityRegressionOps.detail("deployment.get"), { id: ids.deploy });
    assert.equal(d.entity["checkResult"], "health ok");
    assert.ok(d.outgoing.some((e) => e.relationType === "deployedTo" && e.toId === ids.staging));
  } finally {
    await initial.kernel.stop();
  }
  for (const item of checks) await assertDisabled(harness, ids, item);
});
