import assert from "node:assert/strict";
import { test } from "node:test";
import { createEntityAdr, entityAdr } from "../plugins/entity/adr/src/index.ts";
import type { AdrEntity, AdrListItem } from "../plugins/entity/adr/src/spec.ts";
import { resolveScope, withOperations } from "./wiki-data-operations.ts";

const HEAVY_FIELDS = ["context", "decision", "consequences"] as const;
const providers = [["adr", entityAdr, createEntityAdr({ resolveScope })]] as const;

type Invoke = Parameters<Parameters<typeof withOperations>[1]>[0];

const LEGACY_ADR_ITEM = {
  id: "node:adr-legacy",
  validFrom: "2026-12-01T00:00:00.000Z",
  fact: {
    kind: "node",
    value: {
      id: "adr-legacy",
      entityType: "adr",
      title: "Legacy ADR",
      status: "accepted",
      context: "Legacy context",
      decision: "Legacy decision",
      consequences: "Legacy consequences",
      date: "2026-12-01",
      tags: ["adr"],
      version: 1,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-02T00:00:00.000Z",
      updatedBy: "bob",
    },
  },
};

function assertNoHeavyFields(row: AdrListItem) {
  for (const field of HEAVY_FIELDS) assert.equal(field in row, false);
}

async function verifyLegacyAdr(invoke: Invoke) {
  const before = await invoke<{ items: AdrListItem[]; total: number }>("adr.list", {});
  assert.equal(before.total, 1);
  const legacy = before.items[0];
  assert.ok(legacy);
  assert.deepEqual([legacy.id, legacy.shortId, legacy.summary, legacy.createdBy], ["adr-legacy", null, null, null]);
  assertNoHeavyFields(legacy);

  // Updating a legacy ADR must not promote updatedBy ("bob") into createdBy.
  await invoke("adr.update", { requestId: "upd-legacy", id: "adr-legacy", patch: { status: "deprecated" } });
  const after = await invoke<{ items: AdrListItem[] }>("adr.list", {});
  const legacyAfter = after.items.find((a) => a.id === "adr-legacy");
  assert.ok(legacyAfter);
  assert.deepEqual([legacyAfter.shortId, legacyAfter.summary, legacyAfter.createdBy], [null, null, null]);
  assert.equal(legacyAfter.updatedBy, "alice");
  assertNoHeavyFields(legacyAfter);

  const detail = await invoke<{ entity: AdrEntity }>("adr.get", { id: "adr-legacy" });
  assert.deepEqual(
    [detail.entity.context, detail.entity.decision, detail.entity.consequences],
    ["Legacy context", "Legacy decision", "Legacy consequences"],
  );
}

async function verifyNewAdr(invoke: Invoke) {
  const created = await invoke<{ outcome: string; value: { entity: AdrEntity } }>("adr.create", {
    requestId: "new-adr",
    id: "adr-new",
    title: "New ADR",
    summary: "Short summary",
    context: "New context",
    decision: "New decision",
    consequences: "New consequences",
  });
  assert.equal(created.outcome, "committed");
  const autoId = created.value.entity.identifier;
  assert.ok(typeof autoId === "string" && /^adr-\d+$/i.test(autoId), `unexpected identifier: ${String(autoId)}`);

  const list = await invoke<{ items: AdrListItem[]; total: number }>("adr.list", {});
  assert.equal(list.total, 2);
  const listedNew = list.items.find((a) => a.id === "adr-new");
  assert.ok(listedNew);
  assert.deepEqual([listedNew.shortId, listedNew.summary, listedNew.createdBy], [autoId, "Short summary", "alice"]);
  assertNoHeavyFields(listedNew);

  const detail = await invoke<{ entity: AdrEntity }>("adr.get", { id: "adr-new" });
  assert.deepEqual(
    [detail.entity.context, detail.entity.decision, detail.entity.consequences],
    ["New context", "New decision", "New consequences"],
  );
}

void test("adr.list reuses shared readView, preserves null on legacy rows, and omits heavy fields", () =>
  withOperations(
    providers,
    async (invoke) => {
      await verifyLegacyAdr(invoke);
      await verifyNewAdr(invoke);
    },
    [LEGACY_ADR_ITEM],
  ));
