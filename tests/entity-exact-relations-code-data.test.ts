import assert from "node:assert/strict";
import test from "node:test";
import {
  allowsEntityRelation,
  allowsWorkspaceEntityRelation,
  workspaceRelationIndex,
} from "../apps/madarch/src/entities.ts";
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
  for (const s of [repository, directory]) {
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
