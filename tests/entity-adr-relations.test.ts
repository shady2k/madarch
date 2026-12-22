import assert from "node:assert/strict";
import { test } from "node:test";
import { createEntityAdr, entityAdr } from "../plugins/entity/adr/src/index.ts";
import { createEntityMilestone, entityMilestone } from "../plugins/entity/milestone/src/index.ts";
import { resolveScope, withOperations } from "./wiki-data-operations.ts";

const providers = [
  ["adr", entityAdr, createEntityAdr({ resolveScope })],
  ["milestone", entityMilestone, createEntityMilestone({ resolveScope })],
] as const;
type Invoke = Parameters<Parameters<typeof withOperations>[1]>[0];
type Link = { relationType: string; fromId: string; toId: string };
type Detail = { incoming: Link[]; outgoing: Link[] };
const committed = { outcome: "committed" };

async function targets(invoke: Invoke) {
  const create = async (prefix: string, data: Record<string, unknown>) => {
    const { value } = await invoke<{ value: { entity: { id: string } } }>(`${prefix}.create`, {
      ...data,
      requestId: crypto.randomUUID(),
    });
    return value.entity.id;
  };
  const adr = (title: string) => create("adr", { title, context: "A choice is needed", decision: title });
  return {
    newer: await adr("New decision"),
    older: await adr("Old decision"),
    milestone: await create("milestone", { identifier: "MS-1", name: "Release" }),
  };
}

void test("an ADR links to a milestone and supersedes an older ADR", () =>
  withOperations(providers, async (invoke) => {
    const { newer, older, milestone } = await targets(invoke);
    const partOf = { relationType: "partOf", fromId: newer, toId: milestone };
    const supersedes = { relationType: "supersedes", fromId: newer, toId: older };
    for (const link of [partOf, supersedes]) {
      const result = await invoke<{ outcome: string }>("adr.relation.link", { ...link, requestId: link.relationType });
      assert.equal(result.outcome, "committed");
    }
    assert.deepEqual(
      (await invoke<Detail>("adr.get", { id: newer })).outgoing.map((edge) => edge.relationType).sort(),
      ["partOf", "supersedes"],
    );
    assert.equal((await invoke<Detail>("adr.get", { id: older })).incoming[0]?.fromId, newer);
    assert.equal((await invoke<Detail>("milestone.get", { id: milestone })).incoming[0]?.fromId, newer);
    const deletion = { id: older, expectedVersion: 1 };
    assert.deepEqual(await invoke("adr.delete", { ...deletion, requestId: "attempt" }), {
      outcome: "rolled_back",
      conflict: "relations",
    });
    await invoke("milestone.relation.unlink", { ...partOf, requestId: "detach" });
    await invoke("adr.relation.unlink", { ...supersedes, requestId: "unlink" });
    assert.deepEqual((await invoke<Detail>("adr.get", { id: newer })).outgoing, []);
    assert.deepEqual(await invoke("adr.delete", { ...deletion, requestId: "delete" }), committed);
  }));

void test("ADR relations reject the wrong kinds, reversed partOf and self-links", () =>
  withOperations(providers, async (invoke) => {
    const { newer, older, milestone } = await targets(invoke);
    for (const [relationType, fromId, toId] of [
      ["partOf", newer, older],
      ["partOf", milestone, newer],
      ["supersedes", newer, milestone],
      ["supersedes", milestone, older],
      ["supersedes", newer, newer],
    ]) {
      await assert.rejects(
        () => invoke("adr.relation.link", { relationType, fromId, toId, requestId: crypto.randomUUID() }),
        /Operation failed/,
      );
    }
  }));
