import assert from "node:assert/strict";
import test from "node:test";
import {
  allowsEntityRelation,
  allowsWorkspaceEntityRelation,
  workspaceRelationIndex,
} from "../apps/madarch/src/entities.ts";
import { describeRelationIndex } from "../packages/entity-runtime/src/schema.ts";
import { isEntityPublished } from "../packages/entity-runtime/src/grounding.ts";
import { schema as criterion } from "../plugins/entity/acceptance-criterion/src/schema.ts";
import { schema as feature } from "../plugins/entity/feature/src/schema.ts";
import { schema as hypothesis } from "../plugins/entity/hypothesis/src/schema.ts";
import { schema as idea } from "../plugins/entity/idea/src/schema.ts";
import { schema as milestone } from "../plugins/entity/milestone/src/schema.ts";
import { schema as requirement } from "../plugins/entity/requirement/src/schema.ts";
import { schema as research } from "../plugins/entity/research/src/schema.ts";
import { schema as risk } from "../plugins/entity/risk/src/schema.ts";
import { schema as technicalDebt } from "../plugins/entity/technical-debt/src/schema.ts";
import { schema as testCase } from "../plugins/entity/test-case/src/schema.ts";
import { schema as testResult } from "../plugins/entity/test-result/src/schema.ts";
import { schema as account } from "../plugins/entity/account/src/schema.ts";
import { schema as person } from "../plugins/entity/person/src/schema.ts";
import { schema as role } from "../plugins/entity/role/src/schema.ts";
import { schema as team } from "../plugins/entity/team/src/schema.ts";
import { RELATION_RULES as taskRelations } from "../plugins/entity/task/src/store.ts";
import { resolveGroundingPolicy } from "../packages/entity-runtime/src/grounding.ts";
import { schema as useCase } from "../plugins/entity/use-case/src/schema.ts";
import { schema as userJourney } from "../plugins/entity/user-journey/src/schema.ts";
import { schema as userStory } from "../plugins/entity/user-story/src/schema.ts";

void test("verification only allows declared triples", () => {
  assert.equal(allowsEntityRelation("verifies", "requirement", "requirement"), false);
  assert.equal(allowsEntityRelation("verifies", "requirement", "module"), false);
  assert.equal(allowsEntityRelation("verifies", "test-case", "module"), false);
  assert.equal(allowsEntityRelation("verifies", "acceptance-criterion", "module"), true);
  assert.equal(allowsEntityRelation("verifies", "test-case", "requirement"), true);
  assert.equal(allowsEntityRelation("checks", "test-case", "acceptance-criterion"), true);
  assert.equal(allowsEntityRelation("test-result-test", "test-result", "test-case"), true);
});

void test("one declaration supplies both sides of the index", () => {
  const index = describeRelationIndex([requirement, criterion, testCase, testResult]);
  const incoming = index.inverse.get("requirement")?.filter(({ relation }) => relation === "verifies");
  assert.ok(incoming);
  assert.deepEqual(incoming.map(({ from }) => from).sort(), ["acceptance-criterion", "test-case"]);
  const outgoing = index.outgoing.get("acceptance-criterion")?.find(({ to }) => to === "requirement");
  assert.ok(outgoing?.labels?.ru[1]);
  assert.equal(
    incoming.find(({ from }) => from === "acceptance-criterion"),
    outgoing,
  );
  assert.equal(outgoing.class, "one-of");
});

void test("exact links follow workspace enablement without rebuilding their declarations", () => {
  const active = new Set(["test-case", "requirement"]);
  const enabled = (id: string) => active.has(id);
  const allows = () => allowsWorkspaceEntityRelation("verifies", "test-case", "requirement", enabled);
  assert.equal(allows(), true);
  assert.ok(
    workspaceRelationIndex(enabled)
      .inverse.get("requirement")
      ?.some(({ from }) => from === "test-case"),
  );
  active.delete("requirement");
  assert.equal(allows(), false);
  assert.equal(workspaceRelationIndex(enabled).inverse.has("requirement"), false);
  assert.equal(
    workspaceRelationIndex(enabled)
      .outgoing.get("test-case")
      ?.some(({ to }) => to === "requirement") ?? false,
    false,
  );
  active.add("requirement");
  assert.equal(allows(), true);
});

void test("teams and processes domain exact triples and grounding fixes", () => {
  // Exact outgoing relations owned by account, team, person, risk
  assert.equal(allowsEntityRelation("belongsTo", "account", "person"), true);
  assert.equal(allowsEntityRelation("belongsTo", "account", "team"), false);
  assert.equal(allowsEntityRelation("maintainedBy", "account", "person"), true);
  assert.equal(allowsEntityRelation("maintainedBy", "person", "account"), false);
  assert.equal(allowsEntityRelation("memberOf", "team", "organization"), true);
  assert.equal(allowsEntityRelation("memberOf", "team", "team"), false);
  assert.equal(allowsEntityRelation("memberOf", "person", "team"), true);
  assert.equal(allowsEntityRelation("holds", "person", "role"), true);
  assert.equal(allowsEntityRelation("holds", "person", "team"), false);
  assert.equal(allowsEntityRelation("mitigatedBy", "risk", "task"), true);
  assert.equal(allowsEntityRelation("mitigatedBy", "risk", "person"), false);

  // role.scope = team is permitted in partOf required targets and exact triples
  assert.ok(role.relations.required.partOf.target.includes("team"));
  assert.ok(role.relations.exact.some(({ relation, to }) => relation === "partOf" && to === "team"));

  // team without status is not blocked at initial creation; fill still checks memberOf
  assert.deepEqual(resolveGroundingPolicy(team, { name: "Platform" }).requiredRelations, []);
  assert.deepEqual(
    resolveGroundingPolicy(team, { name: "Platform", fillMode: "fill" }).requiredRelations.map((r) => r.relation),
    ["memberOf"],
  );

  // risk and technical-debt accept incoming research -> identifies (declared exact on research)
  assert.ok(risk.relations.in.includes("identifies"));
  assert.ok(technicalDebt.relations.in.includes("identifies"));
  assert.equal(allowsEntityRelation("identifies", "research", "risk"), true);
  assert.equal(allowsEntityRelation("identifies", "research", "technical-debt"), true);

  // task exact implements is enforced by the live workspace relation index
  assert.equal(allowsEntityRelation("implements", "task", "requirement"), true);
  assert.equal(allowsEntityRelation("implements", "task", "feature"), true);
  assert.equal(allowsEntityRelation("implements", "task", "technical-debt"), true);
  assert.equal(allowsEntityRelation("implements", "task", "person"), false);
  // unmigrated legacy source still allowed only for its declared endpoints during Wave 2
  assert.equal(allowsEntityRelation("implements", "pull-request", "task"), true);
  assert.equal(allowsEntityRelation("implements", "pull-request", "person"), false);
  // unmigrated legacy source without own endpoints.implements stays allowed during Wave 2
  assert.equal(allowsEntityRelation("implements", "runtime-scenario", "use-case"), true);
  // disabling task removes its exact outgoing rules from the workspace index
  assert.equal(
    allowsWorkspaceEntityRelation("implements", "task", "requirement", (id) => id !== "task"),
    false,
  );
  const taskImplements: readonly string[] = taskRelations.exact
    .filter((e) => e.relation === "implements")
    .map((e) => e.to);
  assert.ok(taskImplements.includes("requirement"));
  assert.ok(taskImplements.includes("feature"));
  assert.ok(taskImplements.includes("technical-debt"));
  assert.ok(!taskImplements.includes("person"));

  // account owns exact belongsTo/maintainedBy and supplies inverse index on person
  const index = describeRelationIndex([account, person]);
  const personIncoming = index.inverse.get("person")?.map((e) => [e.relation, e.from]);
  assert.ok(personIncoming?.some(([r, f]) => r === "belongsTo" && f === "account"));
  assert.ok(personIncoming?.some(([r, f]) => r === "maintainedBy" && f === "account"));
});

void test("product domain exact triples allow declared pairs only", () => {
  assert.equal(allowsEntityRelation("hasGoal", "product", "goal"), true);
  assert.equal(allowsEntityRelation("hasGoal", "goal", "product"), false);
  assert.equal(allowsEntityRelation("hasSystem", "product", "software-system"), true);
  assert.equal(allowsEntityRelation("delivers", "feature", "goal"), true);
  assert.equal(allowsEntityRelation("inMilestone", "feature", "milestone"), true);
  assert.equal(allowsEntityRelation("milestone-product", "milestone", "product"), true);
  assert.equal(allowsEntityRelation("leads-to", "idea", "hypothesis"), true);
  assert.equal(allowsEntityRelation("leads-to", "idea", "feature"), true);
  assert.equal(allowsEntityRelation("leads-to", "idea", "open-question"), true);
  assert.equal(allowsEntityRelation("leads-to", "feature", "hypothesis"), false);
  assert.equal(allowsEntityRelation("investigates", "research", "hypothesis"), true);
  assert.equal(allowsEntityRelation("identifies", "research", "risk"), true);
  assert.equal(allowsEntityRelation("identifies", "research", "technical-debt"), true);
  assert.equal(allowsEntityRelation("forPersona", "use-case", "persona"), true);
  assert.equal(allowsEntityRelation("forPersona", "feature", "persona"), true);
  assert.equal(allowsEntityRelation("forPersona", "user-story", "persona"), true);
  assert.equal(allowsEntityRelation("primaryActor", "use-case", "role"), true);
  assert.equal(allowsEntityRelation("primaryActor", "user-journey", "persona"), true);
  assert.equal(allowsEntityRelation("supports", "screen", "use-case"), true);
  assert.equal(allowsEntityRelation("usesComponent", "screen", "ui-component"), true);
  assert.equal(allowsEntityRelation("usesComponent", "design-frame", "ui-component"), true);
  assert.equal(allowsEntityRelation("design.frame-screen", "design-frame", "screen"), true);
  assert.equal(allowsEntityRelation("resolved-by", "open-question", "adr"), true);
  assert.equal(allowsEntityRelation("owned-by", "open-question", "person"), true);
});

void test("product domain audit fixes cover reverse edges, statuses, and user-journey creation", () => {
  assert.equal((feature.relations.in as readonly string[]).includes("leads-to"), true);
  assert.equal((hypothesis.relations.in as readonly string[]).includes("leads-to"), true);
  assert.equal((hypothesis.relations.in as readonly string[]).includes("investigates"), true);
  assert.equal((hypothesis.relations.out as readonly string[]).includes("has-statement"), false);
  assert.equal((risk.relations.in as readonly string[]).includes("identifies"), true);
  assert.equal((technicalDebt.relations.in as readonly string[]).includes("identifies"), true);
  assert.equal((useCase.relations.out as readonly string[]).includes("forPersona"), true);

  assert.equal(hypothesis.fields.status.values.includes("validated"), true);
  assert.equal(userStory.fields.status.values.includes("active"), true);
  assert.equal(milestone.fields.status.values.includes("archived"), true);

  assert.equal(isEntityPublished(userJourney, { identifier: "UJ-1", name: "J", outcome: "O" }), false);
  assert.equal(isEntityPublished(userJourney, { identifier: "UJ-1", name: "J", outcome: "O", status: "active" }), true);

  const index = describeRelationIndex([idea, research, hypothesis, feature, useCase, risk, technicalDebt]);
  assert.ok(index.inverse.get("hypothesis")?.some((edge) => edge.relation === "leads-to" && edge.from === "idea"));
  assert.ok(
    index.inverse.get("hypothesis")?.some((edge) => edge.relation === "investigates" && edge.from === "research"),
  );
  assert.ok(index.inverse.get("risk")?.some((edge) => edge.relation === "identifies" && edge.from === "research"));
});
