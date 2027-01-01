import { graphValue, type GraphValue } from "../packages/contracts/graph/src/index.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "bun:test";
import type { MarketplaceCatalog } from "../packages/contracts/marketplace/src/index.ts";
import { createWorkspaceStorage } from "../plugins/storage/workspace/src/index.ts";
import { readOps, writeOps, type WorkspaceOptions } from "../plugins/platform/workspace/src/operations.ts";
import { createWorkspaceStore, type WorkspaceRecord } from "../plugins/platform/workspace/src/store.ts";
import {
  purgeWorkspaceRows,
  type WorkspaceSqlStorage,
  type WorkspaceSqlTx,
} from "../apps/madarch/src/workspace-cleanup.ts";

const emptyCatalog = (): MarketplaceCatalog => ({
  builtin: () => ({ plugins: [], templates: [] }),
  catalog: () => Promise.resolve({ plugins: [], templates: [] }),
});

function makeCtx(workspaceId: string) {
  return {
    workspaceId,
    principal: { id: "tester" },
    revision: "1",
    permissions: ["workspace.read", "workspace.write"],
    opaque: undefined,
    signal: new AbortController().signal,
  };
}

function makeHarness(overrides: Partial<WorkspaceOptions> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alx-5725-"));
  const stateFile = path.join(dir, "workspaces.json");
  const { storage } = createWorkspaceStorage();
  const store = createWorkspaceStore(storage, stateFile);
  const events: string[] = [];
  const options: WorkspaceOptions = {
    store,
    available: new Set<string>(),
    onActiveChange: (ws: WorkspaceRecord) => {
      events.push(`active:${ws.id}:${ws.name}`);
    },
    onActiveClear: () => {
      events.push("clear");
    },
    onDelete: (id: string) => {
      events.push(`delete:${id}`);
    },
    ...overrides,
  };
  const ops = [...readOps(options, emptyCatalog), ...writeOps(options, emptyCatalog)];
  const op = (name: string) => {
    const found = ops.find((item) => item.name === name);
    assert.ok(found, `Missing operation ${name}`);
    return found;
  };
  return {
    dir,
    stateFile,
    storage,
    store,
    events,
    ops,
    op,
    ctx: makeCtx,
    cleanup: () => {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("all workspace operations define non-empty en and ru locales", () => {
  const h = makeHarness();
  try {
    for (const spec of h.ops) {
      assert.ok(spec.locales, `${spec.name} missing locales`);
      for (const lang of ["en", "ru"] as const) {
        const entry: { readonly title?: string } | undefined = spec.locales[lang];
        const title: string | undefined = entry?.title;
        assert.equal(typeof title, "string", `${spec.name} missing locales.${lang}.title`);
        assert.ok(String(title).trim().length > 0, `${spec.name} empty locales.${lang}.title`);
        assert.notEqual(String(title).trim(), spec.name, `${spec.name} locales.${lang}.title must differ from code`);
      }
    }
  } finally {
    h.cleanup();
  }
});

test("workspace.rename updates active and inactive workspaces with proper notifications", async () => {
  const h = makeHarness();
  try {
    const a = h.store.create({ name: "Alpha" });
    const b = h.store.create({ name: "Beta" });
    const inactiveRes = await h.op("workspace.rename").handler({ workspaceId: a.id, name: "Alpha Two" }, h.ctx(b.id));
    assert.equal((inactiveRes as { outcome: string }).outcome, "committed");
    assert.equal(h.store.get(a.id)?.name, "Alpha Two");
    assert.deepEqual(h.events, []);
    const activeRes = await h.op("workspace.rename").handler({ workspaceId: b.id, name: "Beta Two" }, h.ctx(b.id));
    assert.equal((activeRes as { outcome: string }).outcome, "committed");
    assert.equal(h.store.get(b.id)?.name, "Beta Two");
    assert.deepEqual(h.events, [`active:${b.id}:Beta Two`]);
    await assert.rejects(() => h.op("workspace.rename").handler({ workspaceId: b.id, name: "   " }, h.ctx(b.id)));
    await assert.rejects(() =>
      h.op("workspace.rename").handler({ workspaceId: "missing", name: "Valid" }, h.ctx(b.id)),
    );
  } finally {
    h.cleanup();
  }
});

test("workspace.delete removes inactive workspace and its sources without switching active", async () => {
  const h = makeHarness();
  try {
    const a = h.store.create({ name: "Alpha" });
    const b = h.store.create({ name: "Beta" });
    h.storage.transact(h.stateFile, (state) => {
      state.sources = { [a.id]: [{ id: "src-a" }], [b.id]: [{ id: "src-b" }] };
    });
    const res = (await h.op("workspace.delete").handler({ workspaceId: a.id }, h.ctx(b.id))) as {
      outcome: string;
      value: { deletedWorkspaceId: string; activeWorkspaceId: string | null; workspaces: readonly WorkspaceRecord[] };
    };
    assert.equal(res.outcome, "committed");
    assert.equal(res.value.deletedWorkspaceId, a.id);
    assert.equal(res.value.activeWorkspaceId, b.id);
    assert.equal(h.store.get(a.id), undefined);
    assert.deepEqual(h.storage.read(h.stateFile).sources, { [b.id]: [{ id: "src-b" }] });
    assert.deepEqual(h.events, [`delete:${a.id}`]);
  } finally {
    h.cleanup();
  }
});

test("workspace.delete switches to another workspace when deleting active, and clears when deleting last", async () => {
  const h = makeHarness();
  try {
    const a = h.store.create({ name: "Alpha" });
    const b = h.store.create({ name: "Beta" });
    const first = (await h.op("workspace.delete").handler({ workspaceId: b.id }, h.ctx(b.id))) as {
      value: { activeWorkspaceId: string | null };
    };
    assert.equal(first.value.activeWorkspaceId, a.id);
    assert.deepEqual(h.events, [`delete:${b.id}`, `active:${a.id}:Alpha`]);
    h.events.length = 0;
    const second = (await h.op("workspace.delete").handler({ workspaceId: a.id }, h.ctx(a.id))) as {
      value: { activeWorkspaceId: string | null; workspaces: readonly WorkspaceRecord[] };
    };
    assert.equal(second.value.activeWorkspaceId, null);
    assert.equal(second.value.workspaces.length, 0);
    assert.equal(h.store.lastWorkspaceId(), null);
    assert.deepEqual(h.events, [`delete:${a.id}`, "clear"]);
  } finally {
    h.cleanup();
  }
});

test("workspace.delete keeps workspace intact if onDelete fails", async () => {
  const h = makeHarness({
    onDelete: () => {
      throw new Error("DB cleanup failed");
    },
  });
  try {
    const a = h.store.create({ name: "Alpha" });
    await assert.rejects(
      () => h.op("workspace.delete").handler({ workspaceId: a.id }, h.ctx(a.id)),
      /DB cleanup failed/,
    );
    assert.equal(h.store.get(a.id)?.id, a.id);
    assert.equal(h.store.lastWorkspaceId(), a.id);
    assert.deepEqual(h.events, []);
  } finally {
    h.cleanup();
  }
});

function makeFakeStorage(
  presentTables: ReadonlySet<string>,
  executed: { sql: string; params?: readonly GraphValue[] }[],
): WorkspaceSqlStorage {
  const tx: WorkspaceSqlTx = {
    query(statement, params) {
      if (statement.startsWith("SELECT to_regclass")) {
        const table = typeof params?.[0] === "string" ? params[0] : "";
        return Promise.resolve({ rows: [{ oid: presentTables.has(table) ? table : null }] });
      }
      executed.push({ sql: statement, ...(params ? { params: graphValue.array().parse(params) } : {}) });
      return Promise.resolve({ rows: [] });
    },
  };
  return {
    async transaction(_signal, work) {
      const value = await work(tx, Symbol("tx"));
      return { outcome: "committed", value };
    },
  };
}

test("purgeWorkspaceRows deletes all migrated workspace-scoped tables in FK order", async () => {
  const executed: { sql: string; params?: readonly GraphValue[] }[] = [];
  const present = new Set([
    "madarch_graph_justifications",
    "madarch_graph_receipts",
    "madarch_graph_revisions",
    "madarch_events",
    "automation_progress",
    "automation_runs",
    "automation_rules",
    "ai_agent_presets",
    "auth_access_tokens",
    "auth_refresh_tokens",
    "auth_oauth_grants",
    "auth_oauth_codes",
    "auth_delegated_tokens",
    "auth_pairing_requests",
    "madarch_workspace_settings",
  ]);
  await purgeWorkspaceRows(makeFakeStorage(present, executed), "ws-42", new AbortController().signal);
  const sqls = executed.map((item) => item.sql);
  assert.ok(executed.every((item) => item.params?.[0] === "ws-42"));
  assert.ok(!sqls.some((s) => s.includes("madarch_workspace_settings")));
  assert.ok(sqls.some((s) => s.includes("ai_agent_presets")));
  assert.ok(!sqls.some((s) => s.includes("ai_budget_reservations")));
  assert.ok(
    sqls.findIndex((s) => s.includes("automation_progress")) < sqls.findIndex((s) => s.includes("automation_runs")),
  );
  const grantsIdx = sqls.findIndex((s) => s.startsWith("DELETE FROM auth_oauth_grants"));
  assert.ok(sqls.findIndex((s) => s.startsWith("DELETE FROM auth_access_tokens")) < grantsIdx);
  assert.ok(sqls.findIndex((s) => s.startsWith("DELETE FROM auth_refresh_tokens")) < grantsIdx);
});
