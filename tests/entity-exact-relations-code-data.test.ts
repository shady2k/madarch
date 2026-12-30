import assert from "node:assert/strict";
import test from "node:test";
import {
  allowsEntityRelation,
  allowsWorkspaceEntityRelation,
  workspaceRelationIndex,
} from "../apps/madarch/src/entities.ts";
import {
  DB_SCHEMA_DATABASE_FIELDS,
  DB_SCHEMA_KINDS,
  DB_SCHEMA_RELATIONS,
  DB_SCHEMA_TABLE_FIELDS,
  REPO_KINDS,
  REPO_RELATIONS,
} from "../apps/madarch/src/fill-kinds.ts";
import { buildSchemaBatch } from "../plugins/fill/db-schema/src/builder.ts";
import { buildRepoBatch } from "../plugins/fill/repo/src/builder.ts";
import { describeRelationIndex, isEntityPublished } from "../packages/entity-runtime/src/index.ts";
import { schema as commit } from "../plugins/entity/commit/src/schema.ts";
import { schema as database } from "../plugins/entity/database/src/schema.ts";
import { schema as directory } from "../plugins/entity/directory/src/schema.ts";
import { schema as file } from "../plugins/entity/file/src/schema.ts";
import { schema as pullRequest } from "../plugins/entity/pull-request/src/schema.ts";
import { schema as repository } from "../plugins/entity/repository/src/schema.ts";
import { schema as runtimeScenario } from "../plugins/entity/runtime-scenario/src/schema.ts";
import { schema as scenarioStep } from "../plugins/entity/scenario-step/src/schema.ts";
import { schema as stateEvent } from "../plugins/entity/state-event/src/schema.ts";
import { schema as stateMachine } from "../plugins/entity/state-machine/src/schema.ts";
import { schema as state } from "../plugins/entity/state/src/schema.ts";
import { schema as symbol } from "../plugins/entity/symbol/src/schema.ts";
import { schema as table } from "../plugins/entity/table/src/schema.ts";
import { schema as transition } from "../plugins/entity/transition/src/schema.ts";

const domainSchemas = [
  repository,
  directory,
  file,
  symbol,
  commit,
  pullRequest,
  database,
  table,
  stateMachine,
  state,
  stateEvent,
  transition,
  runtimeScenario,
  scenarioStep,
];

void test("code/data exact relations allow only declared triples", () => {
  assert.equal(allowsEntityRelation("code.contains", "repository", "directory"), true);
  assert.equal(allowsEntityRelation("code.contains", "repository", "file"), true);
  assert.equal(allowsEntityRelation("code.contains", "directory", "file"), true);
  assert.equal(allowsEntityRelation("code.contains", "file", "directory"), false);
  assert.equal(allowsEntityRelation("code.directory-repository", "directory", "repository"), true);
  assert.equal(allowsEntityRelation("code.directory-repository", "repository", "directory"), false);
  assert.equal(allowsEntityRelation("code.file-repository", "file", "repository"), true);
  assert.equal(allowsEntityRelation("code.symbol-file", "symbol", "file"), true);
  assert.equal(allowsEntityRelation("code.commit-repository", "commit", "repository"), true);
  assert.equal(allowsEntityRelation("pr-repository", "pull-request", "repository"), true);
  assert.equal(allowsEntityRelation("code.database-repository", "database", "repository"), true);
  assert.equal(allowsEntityRelation("code.table-database", "table", "database"), true);
  assert.equal(allowsEntityRelation("code.references-table", "table", "table"), true);
  assert.equal(allowsEntityRelation("code.reads-table", "symbol", "table"), true);
  assert.equal(allowsEntityRelation("code.reads-table", "file", "table"), false);
  assert.equal(allowsEntityRelation("code.writes-table", "file", "table"), true);
  assert.equal(allowsEntityRelation("code.writes-table", "symbol", "table"), true);
  assert.equal(allowsEntityRelation("imports", "file", "file"), true);
  assert.equal(allowsEntityRelation("state-belongs-to-machine", "state", "state-machine"), true);
  assert.equal(allowsEntityRelation("transition-machine", "transition", "state-machine"), true);
  assert.equal(allowsEntityRelation("transition-from", "transition", "state"), true);
  assert.equal(allowsEntityRelation("transition-to", "transition", "state"), true);
  assert.equal(allowsEntityRelation("transition-event", "transition", "state-event"), true);
  assert.equal(allowsEntityRelation("transition-event", "state-event", "transition"), false);
  assert.equal(allowsEntityRelation("scenario-step-scenario", "scenario-step", "runtime-scenario"), true);
  assert.equal(allowsEntityRelation("arc42.runtime-scenario-system", "runtime-scenario", "software-system"), true);
});

void test("code/data inverse index reuses exact declarations", () => {
  const index = describeRelationIndex(domainSchemas);
  const out = index.outgoing.get("transition")?.find((e) => e.relation === "transition-event");
  const inv = index.inverse.get("state-event")?.find((e) => e.relation === "transition-event");
  assert.ok(out?.labels?.ru[1]);
  assert.equal(inv, out);
  const active = new Set(["transition", "state-event"]);
  const enabled = (id: string) => active.has(id);
  assert.equal(allowsWorkspaceEntityRelation("transition-event", "transition", "state-event", enabled), true);
  active.delete("state-event");
  assert.equal(allowsWorkspaceEntityRelation("transition-event", "transition", "state-event", enabled), false);
  assert.equal(workspaceRelationIndex(enabled).inverse.has("state-event"), false);
});

void test("typed owners do not overlap with generic partOf/hasPart/contains or triggers", () => {
  for (const s of [repository, directory, database]) {
    assert.equal((s.relations.out as readonly string[]).includes("contains"), false, `${s.prefix}.out contains`);
    if ("in" in s.relations) {
      assert.equal((s.relations.in as readonly string[]).includes("partOf"), false, `${s.prefix}.in partOf`);
    }
  }
  assert.equal((file.relations.in as readonly string[]).includes("partOf"), false, "file.in partOf");
  assert.equal((directory.relations.out as readonly string[]).includes("code.directory.contains"), false);
  assert.equal((stateMachine.relations.out as readonly string[]).includes("hasPart"), false);
  assert.equal((state.relations.out as readonly string[]).includes("partOf"), false);
  assert.equal((state.relations.in as readonly string[]).includes("hasPart"), false);
  assert.equal((runtimeScenario.relations.out as readonly string[]).includes("hasPart"), false);
  assert.equal((scenarioStep.relations.out as readonly string[]).includes("partOf"), false);
  for (const s of [stateEvent, transition, scenarioStep]) {
    assert.equal((s.relations.out as readonly string[]).includes("triggers"), false, `${s.prefix}.out triggers`);
    assert.equal((s.relations.in as readonly string[]).includes("triggers"), false, `${s.prefix}.in triggers`);
  }
});

void test("state-event without status is not blocked as published on initial creation", () => {
  assert.equal(isEntityPublished(stateEvent, { name: "submitted" }), false);
  assert.equal(isEntityPublished(stateEvent, { name: "submitted", status: "active" }), true);
});

void test("repo fill emits exact code.contains triples and skips duplicate file->contains->symbol", () => {
  const kindToPrefix = new Map<string, string>([
    [REPO_KINDS.repository, "repository"],
    [REPO_KINDS.directory, "directory"],
    [REPO_KINDS.file, "file"],
    [REPO_KINDS.module, "module"],
    [REPO_KINDS.symbol, "symbol"],
    [REPO_KINDS.account, "account"],
    [REPO_KINDS.commit, "commit"],
  ]);
  const batch = buildRepoBatch(
    {
      name: "demo",
      url: "https://example.com/demo.git",
      defaultBranch: "main",
      commitSha: "abc123",
      files: [
        {
          path: "package.json",
          bytes: 24,
          binary: false,
          digest: "d0",
          content: '{"name":"demo-root"}\n',
        },
        {
          path: "packages/foo/package.json",
          bytes: 26,
          binary: false,
          digest: "d3",
          content: '{"name":"@demo/foo"}\n',
        },
        {
          path: "src/helper.ts",
          bytes: 40,
          binary: false,
          digest: "d1",
          content: "export function helper() { return 1; }\n",
        },
        {
          path: "src/index.ts",
          bytes: 80,
          binary: false,
          digest: "d2",
          content: 'import { helper } from "./helper";\nexport function run() { return helper(); }\n',
        },
      ],
      commits: [],
    },
    REPO_KINDS,
    REPO_RELATIONS,
    "2026-12-30T00:00:00Z",
    "2026-12-30T00:00:00Z",
    new AbortController().signal,
  );
  const rels = batch.intents.flatMap((i) => (i.intent === "relation" ? [i] : []));
  assert.ok(rels.length > 0);
  for (const r of rels) {
    const from = kindToPrefix.get(r.fromKind);
    const to = kindToPrefix.get(r.toKind);
    assert.ok(from && to, `unknown kinds ${r.fromKind} -> ${r.toKind}`);
    assert.equal(
      allowsEntityRelation(r.relationType, from, to),
      true,
      `disallowed relation ${from} -${r.relationType}-> ${to}`,
    );
  }
  assert.equal(
    rels.some(
      (r) =>
        r.relationType === "code.contains" && r.fromKind === REPO_KINDS.repository && r.toKind === REPO_KINDS.directory,
    ),
    true,
  );
  assert.equal(
    rels.some(
      (r) => r.relationType === "code.contains" && r.fromKind === REPO_KINDS.directory && r.toKind === REPO_KINDS.file,
    ),
    true,
  );
  assert.equal(
    rels.some(
      (r) => r.relationType === "contains" && r.fromKind === REPO_KINDS.file && r.toKind === REPO_KINDS.symbol,
    ),
    false,
  );
  assert.equal(
    rels.some(
      (r) =>
        r.relationType === "contains" &&
        r.fromKind === REPO_KINDS.module &&
        (r.toKind === REPO_KINDS.repository || r.toKind === REPO_KINDS.directory),
    ),
    false,
  );
  assert.equal(
    rels.some(
      (r) =>
        r.relationType === "code.module-folder" &&
        r.fromKind === REPO_KINDS.module &&
        r.toKind === REPO_KINDS.directory,
    ),
    true,
  );
  const modules = batch.intents.filter((i) => i.intent === "entity" && i.entityKind === REPO_KINDS.module);
  assert.equal(modules.length, 2);
  for (const mod of modules) {
    assert.equal(mod.intent === "entity" && mod.ownerKind, REPO_KINDS.repository);
  }
  const sym = batch.intents.find((i) => i.intent === "entity" && i.entityKind === REPO_KINDS.symbol);
  assert.ok(sym && sym.intent === "entity");
  assert.equal(sym.ownerKind, REPO_KINDS.file);
});

void test("db-schema fill emits exact owner and table relations without database->contains->table", () => {
  const kindToPrefix = new Map<string, string>([
    [DB_SCHEMA_KINDS.repository, "repository"],
    [DB_SCHEMA_KINDS.file, "file"],
    [DB_SCHEMA_KINDS.database, "database"],
    [DB_SCHEMA_KINDS.table, "table"],
  ]);
  const batch = buildSchemaBatch(
    {
      sourceName: "demo",
      commitSha: "abc123",
      files: [
        {
          path: "migrations/001.sql",
          digest: "d1",
          isSql: true,
          content:
            "CREATE TABLE users (id integer PRIMARY KEY);\nCREATE TABLE orders (id integer PRIMARY KEY, user_id integer REFERENCES users(id));\n",
        },
      ],
    },
    DB_SCHEMA_KINDS,
    DB_SCHEMA_RELATIONS,
    DB_SCHEMA_TABLE_FIELDS,
    "2026-12-30T00:00:00Z",
    "2026-12-30T00:00:00Z",
    DB_SCHEMA_DATABASE_FIELDS,
  );
  const rels = batch.intents.flatMap((i) => (i.intent === "relation" ? [i] : []));
  assert.ok(rels.length > 0);
  for (const r of rels) {
    const from = kindToPrefix.get(r.fromKind);
    const to = kindToPrefix.get(r.toKind);
    assert.ok(from && to, `unknown kinds ${r.fromKind} -> ${r.toKind}`);
    assert.equal(
      allowsEntityRelation(r.relationType, from, to),
      true,
      `disallowed relation ${from} -${r.relationType}-> ${to}`,
    );
  }
  assert.equal(
    rels.some(
      (r) =>
        r.relationType === "contains" && r.fromKind === DB_SCHEMA_KINDS.database && r.toKind === DB_SCHEMA_KINDS.table,
    ),
    false,
  );
  assert.equal(
    rels.some(
      (r) =>
        r.relationType === "code.writes-table" &&
        r.fromKind === DB_SCHEMA_KINDS.file &&
        r.toKind === DB_SCHEMA_KINDS.table,
    ),
    true,
  );
  assert.equal(
    rels.some(
      (r) =>
        r.relationType === "code.references-table" &&
        r.fromKind === DB_SCHEMA_KINDS.table &&
        r.toKind === DB_SCHEMA_KINDS.table,
    ),
    true,
  );
  const tables = batch.intents.filter((i) => i.intent === "entity" && i.entityKind === DB_SCHEMA_KINDS.table);
  assert.equal(tables.length, 2);
  for (const t of tables) {
    assert.equal(t.intent === "entity" && t.ownerKind, DB_SCHEMA_KINDS.database);
  }
});
