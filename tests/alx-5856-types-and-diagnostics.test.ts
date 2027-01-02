import assert from "node:assert/strict";
import { test } from "node:test";
import {
  readCallerValidationIssues,
  readOperationValidationIssues,
  type EntitySchemaMetadata,
  type EntityWriteAction,
  type EntityWriteDescription,
  type OperationContext,
  type OperationSchema,
} from "../packages/contracts/operations/src/index.ts";
import { entityInputs } from "../packages/entity-runtime/src/entity-inputs.ts";
import { relationInputs } from "../packages/entity-runtime/src/relation-inputs.ts";
import { schemaView, type EntitySchema } from "../packages/entity-runtime/src/schema.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { writeSchema } from "../plugins/data/graph-operations/src/graph-operations.operation-schemas.ts";
import { typesOperation } from "../plugins/data/graph-operations/src/types.ts";
import { schema as stateSchema } from "../plugins/entity/state/src/schema.ts";
import { schema as transitionSchema } from "../plugins/entity/transition/src/schema.ts";
import { schema as testCaseSchema } from "../plugins/entity/test-case/src/schema.ts";
import { schema as acceptanceCriterionSchema } from "../plugins/entity/acceptance-criterion/src/schema.ts";
import { schema as roleSchema } from "../plugins/entity/role/src/schema.ts";
import { schema as useCaseSchema } from "../plugins/entity/use-case/src/schema.ts";
import { schema as requirementSchema } from "../plugins/entity/requirement/src/schema.ts";
import { schema as stateEventSchema } from "../plugins/entity/state-event/src/schema.ts";
import { ADR_TYPE_RULE } from "../plugins/entity/adr/src/spec.ts";
import {
  createSchema as adrCreateSchema,
  updateSchema as adrUpdateSchema,
} from "../plugins/entity/adr/src/input.operation-schemas.ts";

const validator = createContractValidator();

function captureError(run: () => void): Error {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof Error);
    return error;
  }
  assert.fail("Expected validation failure");
}

void test("quoteId on quote-ref returns safe JSON Pointer and discriminant hint to caller while logs stay masked", () => {
  const assertWrite = validator.compile(writeSchema);
  const error = captureError(() => {
    assertWrite({
      key: "alx-5856-quote-id",
      create: {
        type: "requirement",
        input: { statement: "Show a receipt." },
        grounding: { kind: "quote-ref", quoteId: "q-123" },
      },
    });
  });

  const logIssues = readOperationValidationIssues(error);
  assert.ok(logIssues?.length);
  assert.doesNotMatch(JSON.stringify(logIssues), /quoteId|q-123/);
  assert.ok(logIssues.some((issue) => issue.code === "additionalProperties" && issue.path.includes("<field>")));
  assert.ok(logIssues.some((issue) => issue.fix.includes('kind="quote-ref"')));

  const callerIssues = readCallerValidationIssues(error);
  assert.ok(callerIssues?.length);
  const extra = callerIssues.find((issue) => issue.code === "additionalProperties");
  assert.ok(extra);
  assert.equal(extra.path, "/create/grounding/quoteId");
  assert.match(extra.fix, /kind="quote-ref"/);
  assert.match(extra.fix, /id, kind/);
  assert.doesNotMatch(JSON.stringify(callerIssues), /q-123/);

  const missing = callerIssues.find((issue) => issue.code === "required");
  assert.ok(missing);
  assert.equal(missing.path, "/create/grounding/id");
  assert.doesNotMatch(JSON.stringify(error), /quoteId|q-123/);
});

void test("sensitive unknown keys remain masked even in caller-facing diagnostics", () => {
  const assertWrite = validator.compile(writeSchema);
  const error = captureError(() => {
    assertWrite({
      key: "alx-5856-secret-key",
      create: {
        type: "requirement",
        input: { statement: "Show a receipt." },
        grounding: { kind: "quote-ref", id: "q-1", password: "secret-value" },
      },
    });
  });
  const callerIssues = readCallerValidationIssues(error);
  assert.ok(callerIssues?.length);
  const extra = callerIssues.find((issue) => issue.code === "additionalProperties");
  assert.ok(extra);
  assert.equal(extra.path, "/create/grounding/<field>");
  assert.doesNotMatch(JSON.stringify(callerIssues), /password|secret-value/);
});

const standardSchemas: readonly EntitySchema[] = [
  stateSchema,
  transitionSchema,
  testCaseSchema,
  acceptanceCriterionSchema,
  roleSchema,
  useCaseSchema,
  requirementSchema,
  stateEventSchema,
];

function buildContext(): OperationContext {
  const visible = new Map<string, EntitySchemaMetadata>();
  const writes = new Map<string, Readonly<Partial<Record<EntityWriteAction, EntityWriteDescription>>>>();

  for (const s of standardSchemas) {
    visible.set(s.prefix, schemaView(s) as unknown as EntitySchemaMetadata);
    const inputs = entityInputs(s);
    const rels = { relationType: { type: "string" }, fromId: { type: "string" }, toId: { type: "string" } };
    writes.set(s.prefix, {
      create: { operation: `${s.prefix}.create`, inputSchema: inputs.create },
      update: { operation: `${s.prefix}.update`, inputSchema: inputs.update },
      "relation.link": {
        operation: `${s.prefix}.relation.link`,
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["requestId", "relationType", "fromId", "toId"],
          properties: { requestId: { type: "string" }, ...rels },
        },
      },
    });
  }
  visible.set("state-machine", { title: "State machine" });
  visible.set("file", { title: "File" });
  visible.set("software-system", { title: "Software system" });
  visible.set("product", { title: "Product" });
  visible.set("organization", { title: "Organization" });
  visible.set("team", { title: "Team" });
  visible.set("persona", { title: "Persona" });
  visible.set("feature", { title: "Feature" });
  visible.set("statement", { title: "Statement" });
  visible.set("quote", { title: "Quote" });
  visible.set("adr", ADR_TYPE_RULE as unknown as EntitySchemaMetadata);
  const adrRels = relationInputs(ADR_TYPE_RULE);
  writes.set("adr", {
    create: { operation: "adr.create", inputSchema: adrCreateSchema as unknown as OperationSchema },
    update: { operation: "adr.update", inputSchema: adrUpdateSchema as unknown as OperationSchema },
    "relation.link": { operation: "adr.relation.link", inputSchema: adrRels.link as unknown as OperationSchema },
    "relation.unlink": { operation: "adr.relation.unlink", inputSchema: adrRels.unlink as unknown as OperationSchema },
  });

  return {
    principal: { id: "tester" },
    workspaceId: "ws-test",
    revision: "1",
    opaque: undefined,
    signal: new AbortController().signal,
    audit: {
      actor: { id: "tester", kind: "agent", name: "Tester" },
      via: "cli",
      effectivePrincipal: { id: "tester", revision: "1", scope: { permissions: ["graph.read"] } },
    },
    visibleEntitySchemas: () => visible,
    describeEntityWrites: (type) => writes.get(type) ?? {},
  };
}

type CompactDetail = {
  type: string;
  prerequisites: {
    relation: string;
    targetTypes: string[];
    minCount: number;
    requiredWhen: string;
    requiredFor?: string[];
    direction?: string;
    parent?: boolean;
    dependsOn?: string;
  }[];
  fields: { name: string; type: string; required: boolean; generatedOnCreate?: true; values?: string[] }[];
  actions?: {
    action: string;
    operation: string;
    contract?: string;
    required: string[];
    requiredRelations?: Record<string, { count: number; targetTypes: string[]; dependsOn?: string }>;
    relationField?: string;
  }[];
  grounding?: {
    kinds: { kind: string; required: string[] }[];
    fields?: string[];
    publication?: { field?: string; values: string[] };
    allowedReferenceTargets?: Record<string, string[]>;
  };
};

async function describe(type: string): Promise<CompactDetail> {
  return (await typesOperation.handler({ type }, buildContext())) as CompactDetail;
}

void test("compact types projects real write plan metadata for the 6 types, lifecycle phases, and native ADR", async () => {
  const state = await describe("state");
  assert.ok(state.fields.some((f) => f.name === "ownerId" && f.required));
  assert.ok(state.actions?.some((a) => a.action === "create" && a.contract === "generic"));

  const transition = await describe("transition");
  const transitionCreate = transition.actions?.find((a) => a.action === "create");
  assert.ok(transitionCreate?.requiredRelations?.["transition-from"]);
  assert.equal(transitionCreate.requiredRelations["transition-from"].dependsOn, "state-belongs-to-machine");
  assert.ok(transitionCreate.requiredRelations["transition-to"]);

  const testCase = await describe("test-case");
  assert.ok(testCase.fields.some((f) => f.name === "ownerId" && f.required));

  const ac = await describe("acceptance-criterion");
  assert.ok(ac.fields.some((f) => f.name === "identifier" && f.generatedOnCreate === true && !f.required));
  const acCreate = ac.actions?.find((a) => a.action === "create");
  assert.ok(acCreate?.requiredRelations?.["verifies"]);
  assert.ok(acCreate.requiredRelations["verifies"].targetTypes.includes("requirement"));

  const role = await describe("role");
  const roleCreate = role.actions?.find((a) => a.action === "create");
  assert.deepEqual(roleCreate?.requiredRelations?.["partOf"]?.targetTypes, [
    "product",
    "software-system",
    "organization",
    "team",
  ]);
  assert.ok(role.grounding?.kinds.some((k) => k.kind === "quote-ref"));

  const useCase = await describe("use-case");
  assert.ok(useCase.fields.some((f) => f.name === "identifier" && f.generatedOnCreate === true));
  const primary = useCase.prerequisites.find((p) => p.relation === "primaryActor");
  assert.ok(primary);
  assert.equal(primary.requiredWhen, "lifecycle");
  assert.deepEqual(primary.requiredFor, ["active", "fill"]);

  const stateEvent = await describe("state-event");
  const transitionEvent = stateEvent.prerequisites.find((p) => p.relation === "transition-event");
  assert.ok(transitionEvent);
  assert.equal(transitionEvent.requiredWhen, "lifecycle");
  assert.deepEqual(transitionEvent.requiredFor, ["active"]);
  assert.equal(transitionEvent.direction, "in");
  assert.equal(transitionEvent.parent, true);

  const requirement = await describe("requirement");
  assert.doesNotMatch(JSON.stringify(requirement), /"(?:schema|locales|schemaOperation|detail|requestId|evidence)":/);
  assert.deepEqual(
    requirement.grounding?.kinds.map((k) => k.kind),
    ["quote", "quote-ref", "citation"],
  );

  const adr = await describe("adr");
  assert.ok(adr.fields.some((f) => f.name === "context" && f.required));
  assert.ok(adr.fields.some((f) => f.name === "decision" && f.required));
  assert.ok(adr.fields.some((f) => f.name === "status" && f.values?.includes("accepted")));
  const adrCreate = adr.actions?.find((a) => a.action === "create");
  assert.equal(adrCreate?.contract, "native");
  assert.equal(adrCreate?.operation, "adr.create");
  const adrLink = adr.actions?.find((a) => a.action === "relation.link");
  assert.equal(adrLink?.contract, "native");
  assert.equal(adrLink?.relationField, "relationType");
  assert.deepEqual(adr.grounding?.publication, { field: "status", values: ["accepted"] });
});
