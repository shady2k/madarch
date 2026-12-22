import assert from "node:assert/strict";
import { it } from "node:test";
import { graph } from "../packages/contracts/graph/src/index.ts";
import { operations, type OperationContext } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createEntityBlock, entityBlock } from "../plugins/entity/block/src/index.ts";
import { createEntityComponent, entityComponent } from "../plugins/entity/component/src/index.ts";
import { createEntityService, entityService } from "../plugins/entity/service/src/index.ts";
import { createEntityStatement, entityStatement } from "../plugins/entity/statement/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraph, createTestHost } from "./dev-workspace-graph.ts";

interface EdgeView {
  readonly id: string;
  readonly relationType: string;
  readonly fromId: string;
  readonly toId: string;
}
interface EntityView {
  readonly entity: Record<string, unknown> & { readonly id: string; readonly version: number };
  readonly outgoing: readonly EdgeView[];
  readonly incoming: readonly EdgeView[];
}

const resolveScope = (c: OperationContext) => ({
  graphId: c.workspaceId,
  revision: c.revision,
  subject: c.principal.id,
});

const stmtPayload = (name: string, text: string) => ({
  page: "kernel",
  name,
  section: null,
  order: 1,
  text,
  language: "en",
  author: "tester",
  authorKind: "person",
  availability: "available",
  support: "supported",
  acceptance: "accepted",
  freshness: "fresh",
  staleReason: null,
});

function buildKernel(withPeers: boolean) {
  const specs = [
    ["block", entityBlock, createEntityBlock],
    ...(withPeers
      ? ([
          ["service", entityService, createEntityService],
          ["component", entityComponent, createEntityComponent],
          ["statement", entityStatement, createEntityStatement],
        ] as const)
      : []),
  ] as const;
  const providers = specs.map(([prefix, token]) => ({ prefix, owner: prefix, token }));
  const perms = specs.flatMap(([p]) => [`${p}.read`, `${p}.write`]);
  const host = createTestHost("tester", "block-ws", perms);
  return createKernel({
    plugins: [
      createMemoryGraph().plugin,
      ...specs.map(([, , create]) => create({ resolveScope })),
      createOperations({ host, providers }),
    ],
    grants: {
      "memory-graph": { read: [], provide: [graph.name] },
      operations: { read: providers.map((p) => p.token.name), provide: [operations.name] },
      ...Object.fromEntries(
        providers.map((p) => [`system.entity.${p.prefix}`, { read: [graph.name], provide: [p.token.name] }]),
      ),
    },
  });
}

async function boot(withPeers = false) {
  const kernel = buildKernel(withPeers);
  await kernel.start();
  let seq = 0;
  const req = () => `req-${String(++seq)}`;
  const call = <T>(name: string, input: unknown) =>
    kernel.use(operations, (api) => api.invoke(name, input)) as Promise<T>;
  const create = async (prefix: string, fields: object) => {
    const res = await call<{ outcome: string; value: { entity: { id: string } } }>(`${prefix}.create`, {
      requestId: req(),
      ...fields,
    });
    assert.equal(res.outcome, "committed");
    return res.value.entity.id;
  };
  const link = (relationType: string, fromId: string, toId: string) =>
    call<{ outcome: string; value: { relation: EdgeView } }>("block.relation.link", {
      requestId: req(),
      relationType,
      fromId,
      toId,
    });
  return { kernel, call, create, link, req };
}

type Env = Awaited<ReturnType<typeof boot>>;

async function seedLinkedGraph(env: Env) {
  const svcId = await env.create("service", { name: "madarch" });
  const compId = await env.create("component", {
    name: "kernel",
    title: "Kernel",
    componentKind: "kernel",
    ownerId: svcId,
  });
  const blockA = await env.create("block", { name: "kernel-intro", title: "Intro" });
  const blockB = await env.create("block", { name: "kernel-arch", title: "Architecture" });
  const stmtId = await env.create("statement", stmtPayload("uses-cordis", "Kernel uses Cordis."));
  await env.link("has-block", compId, blockA);
  await env.link("has-block", svcId, blockB);
  await env.link("has-statement", blockA, stmtId);
  await env.link("has-statement", blockB, stmtId);
  return { svcId, compId, blockA, blockB, stmtId };
}

const edgeTriples = (edges: readonly EdgeView[]) => edges.map((e) => [e.relationType, e.fromId, e.toId]);

void it("starts plugins/entity/block in isolation with ru/en locales and CRUD", async () => {
  const env = await boot(false);
  try {
    const schema = await env.call<Record<string, unknown>>("block.schema", {});
    assert.equal(schema.prefix, "block");
    assert.equal(schema.kind, "doc.block");
    assert.equal(schema.catalogId, "local.block");
    assert.equal(schema.idPrefix, "block-");
    assert.equal(schema.titleField, "title");
    assert.deepEqual(schema.key, ["name"]);
    assert.deepEqual(schema.fields, ["name", "title"]);
    const locales = schema.locales as { en: Record<string, string>; ru: Record<string, string> };
    assert.equal(locales.en.title, "Block");
    assert.equal(locales.ru.title, "Блок");

    const id = await env.create("block", { name: "kernel-intro", title: "Introduction" });
    assert.ok(id.startsWith("block-"));
    const updated = await env.call<{ outcome: string; value: { entity: { title: string; version: number } } }>(
      "block.update",
      { id, requestId: env.req(), patch: { title: "Kernel overview" } },
    );
    assert.equal(updated.outcome, "committed");
    assert.equal(updated.value.entity.title, "Kernel overview");
    assert.equal(updated.value.entity.version, 2);

    await assert.rejects(() => env.call("block.update", { id, requestId: env.req(), patch: { name: "x" } }));
    await assert.rejects(() => env.create("block", { name: "bad-pos", title: "Bad", position: "a0" }));
    await assert.rejects(() => env.create("block", { name: "bad-owner", title: "Bad", ownerId: "comp-1" }));
  } finally {
    await env.kernel.stop();
  }
});

void it("supports statement -> block -> entity inverse links and shared statements", async () => {
  const env = await boot(true);
  try {
    const { svcId, compId, blockA, blockB, stmtId } = await seedLinkedGraph(env);
    const stmtView = await env.call<EntityView>("statement.get", { id: stmtId });
    assert.deepEqual(
      edgeTriples(stmtView.incoming).sort(),
      [
        ["has-statement", blockA, stmtId],
        ["has-statement", blockB, stmtId],
      ].sort(),
    );
    const blockView = await env.call<EntityView>("block.get", { id: blockA });
    assert.deepEqual(edgeTriples(blockView.incoming), [["has-block", compId, blockA]]);
    assert.deepEqual(edgeTriples(blockView.outgoing), [["has-statement", blockA, stmtId]]);
    const svcView = await env.call<EntityView>("service.get", { id: svcId });
    assert.deepEqual(
      svcView.outgoing.filter((e) => e.relationType === "has-block").map((e) => [e.fromId, e.toId]),
      [[svcId, blockB]],
    );
    await env.call("block.relation.unlink", {
      requestId: env.req(),
      relationType: "has-statement",
      fromId: blockA,
      toId: stmtId,
    });
    const afterUnlink = await env.call<EntityView>("statement.get", { id: stmtId });
    assert.deepEqual(edgeTriples(afterUnlink.incoming), [["has-statement", blockB, stmtId]]);
  } finally {
    await env.kernel.stop();
  }
});

void it("enforces endpoint directions and types for has-block and has-statement", async () => {
  const env = await boot(true);
  try {
    const svcId = await env.create("service", { name: "madarch" });
    const compId = await env.create("component", {
      name: "kernel",
      title: "Kernel",
      componentKind: "kernel",
      ownerId: svcId,
    });
    const blockA = await env.create("block", { name: "b-a", title: "A" });
    const blockB = await env.create("block", { name: "b-b", title: "B" });
    const stmtId = await env.create("statement", stmtPayload("s-1", "Fact"));

    await assert.rejects(() => env.link("has-block", blockA, blockB), /Operation failed/);
    await assert.rejects(() => env.link("has-block", stmtId, blockA), /Operation failed/);
    await assert.rejects(() => env.link("has-block", blockA, compId), /Operation failed/);
    await assert.rejects(() => env.link("has-statement", stmtId, blockA), /Operation failed/);
    await assert.rejects(() => env.link("has-statement", blockA, compId), /Operation failed/);
  } finally {
    await env.kernel.stop();
  }
});
