import assert from "node:assert/strict";
import { test } from "bun:test";
import { eventLog, eventLogAppended } from "../packages/contracts/event-log/src/index.ts";
import { platformEvents, queue } from "../packages/contracts/queue/src/index.ts";
import { storage } from "../packages/contracts/storage/src/index.ts";
import { admitPlugins, freezeGrants, validateGraph } from "../packages/kernel/src/lifecycle.ts";
import { createEvents } from "../plugins/platform/events/src/index.ts";
import { createPgBossQueue } from "../plugins/queue/pg-boss/src/index.ts";
import { createPostgres } from "../plugins/storage/postgres/src/index.ts";

test("postgres, queue and events boot without a dependency cycle", () => {
  const postgres = createPostgres({ connectionString: "postgres://localhost/unused", max: 1, eventLog: true });
  const plugins = [postgres, createPgBossQueue(), createEvents({ eventRegistry: () => [] })];
  const grants = freezeGrants({
    postgres: { read: [], provide: [storage, eventLog] },
    "pg-boss": { read: [storage], provide: [queue] },
    events: { read: [queue, eventLog], provide: [{ ...platformEvents, extensions: [eventLogAppended] }] },
  });
  const admitted = admitPlugins(plugins, grants);
  assert.doesNotThrow(() => {
    validateGraph(admitted);
  });
  assert.deepEqual(postgres.manifest.requires, []);
  assert.equal(postgres.manifest.optional, undefined);
  assert.deepEqual(
    postgres.manifest.provides.map((ref) => ref.name),
    [storage.name, eventLog.name],
  );
});
