import assert from "node:assert/strict";
import { it } from "node:test";
import {
  bootBlockEnv,
  committedId,
  seedPeers,
  stmtPayload,
  triples,
  type ApplyResult,
  type EntityView,
} from "./block-plugin-harness.ts";

void it("starts isolated, exposes ru/en locales, and validates block CRUD", async () => {
  const env = await bootBlockEnv(false);
  try {
    const schema = await env.call<{
      prefix: string;
      catalogId: string;
      kind: string;
      idPrefix?: string;
      locales: Record<string, { title: string }>;
    }>("block.schema", {});
    assert.deepEqual(
      [schema.prefix, schema.catalogId, schema.kind, schema.idPrefix],
      ["block", "local.block", "doc.block", undefined],
    );
    assert.deepEqual([schema.locales.en?.title, schema.locales.ru?.title], ["Block", "Блок"]);
    const id = await env.create("block", { name: "intro", title: "Overview" });
    assert.ok(id.startsWith("block-"));
    assert.equal((await env.call<EntityView>("block.get", { id })).entity.title, "Overview");
    await env.call("block.update", { id, requestId: env.req(), patch: { title: "Updated Overview" } });
    assert.equal((await env.call<EntityView>("block.get", { id })).entity.title, "Updated Overview");
    await assert.rejects(
      () => env.call("block.update", { id, requestId: env.req(), patch: { name: "other" } }),
      /Invalid input/,
    );
    await assert.rejects(() => env.create("block", { name: "bad", title: "Bad", position: "a0" }), /Invalid input/);
    await assert.rejects(() => env.create("block", { name: "bad-o", title: "Bad", ownerId: "svc-1" }), /Invalid input/);
  } finally {
    await env.stop();
  }
});

void it("uses ordered placement, enforces singleOwner on has-block, and supports move", async () => {
  const env = await bootBlockEnv(true);
  try {
    const { svcId, compId, blockA, blockB } = await seedPeers(env);
    const idA = committedId(await env.link("has-block", compId, blockA, { note: "lead" }));
    const idB = committedId(await env.link("has-block", compId, blockB));
    const [posA, posB] = [await env.readPos(idA), await env.readPos(idB)];
    assert.ok(posA < posB);
    assert.deepEqual(await env.link("has-block", svcId, blockA), { outcome: "rolled_back", conflict: "placement" });
    await assert.rejects(() => env.move("has-block", compId, blockB, 1, { at: "first", edgeId: idA }), /Invalid input/);
    await assert.rejects(() => env.move("has-block", compId, blockB, 1, { at: "before" }), /Invalid input/);
    assert.equal(await env.readPos(idB), posB);
    const moved = await env.move("has-block", compId, blockB, 1, { at: "before", edgeId: idA });
    assert.equal(moved.outcome, "committed");
    assert.equal(moved.value?.entity.version, 2);
    assert.ok((await env.readPos(idB)) < posA);
    assert.deepEqual(await env.move("has-block", compId, blockB, 1, { at: "last" }), {
      outcome: "rolled_back",
      conflict: "version",
    });
    await assert.rejects(() => env.link("has-block", compId, blockA, { position: "a0" }), /Invalid input/);
  } finally {
    await env.stop();
  }
});

void it("supports reverse links and blocks statement write surface for block source", async () => {
  const env = await bootBlockEnv(true);
  try {
    const { svcId, compId, blockA, blockB } = await seedPeers(env);
    const stmtId = await env.create("statement", stmtPayload("shared", "Shared statement"));
    committedId(await env.link("has-block", compId, blockA));
    committedId(await env.link("has-block", svcId, blockB));
    committedId(await env.link("has-statement", blockA, stmtId));
    committedId(await env.link("has-statement", blockB, stmtId));
    const stmtIn = triples((await env.call<EntityView>("statement.get", { id: stmtId })).incoming).sort();
    const expected = [
      ["has-statement", blockA, stmtId],
      ["has-statement", blockB, stmtId],
    ].sort();
    assert.deepEqual(stmtIn, expected);
    const blockView = await env.call<EntityView>("block.get", { id: blockA });
    assert.deepEqual(triples(blockView.incoming), [["has-block", compId, blockA]]);
    assert.deepEqual(triples(blockView.outgoing), [["has-statement", blockA, stmtId]]);
    const bs = { relationType: "has-statement", fromId: blockA, toId: stmtId };
    await assert.rejects(
      () => env.call("statement.relation.link", { requestId: env.req(), ...bs }),
      /Operation failed/,
    );
    await assert.rejects(
      () => env.call("statement.relation.unlink", { requestId: env.req(), ...bs }),
      /Operation failed/,
    );
    const legacy = { requestId: env.req(), relationType: "has-statement", fromId: compId, toId: stmtId };
    assert.equal((await env.call<ApplyResult>("statement.relation.link", legacy)).outcome, "committed");
    assert.equal(
      (await env.call<ApplyResult>("block.relation.unlink", { requestId: env.req(), ...bs })).outcome,
      "committed",
    );
  } finally {
    await env.stop();
  }
});

void it("enforces endpoint directions and types for has-block and has-statement", async () => {
  const env = await bootBlockEnv(true);
  try {
    const { compId, blockA, blockB } = await seedPeers(env);
    const stmtId = await env.create("statement", stmtPayload("s1", "One"));
    assert.equal((await env.link("has-block", blockA, blockB)).conflict, "placement");
    assert.equal((await env.link("has-block", stmtId, blockA)).conflict, "placement");
    assert.equal((await env.link("has-statement", stmtId, blockA)).conflict, "placement");
    assert.equal((await env.link("has-statement", blockA, compId)).conflict, "placement");
  } finally {
    await env.stop();
  }
});
