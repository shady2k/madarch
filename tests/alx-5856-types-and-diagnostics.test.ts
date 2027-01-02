import assert from "node:assert/strict";
import { test } from "node:test";
import type { Graph, Scope } from "../packages/contracts/graph/src/index.ts";
import {
  readCallerValidationIssues,
  readOperationValidationIssues,
  type EntitySchemaMetadata,
  type EntityWriteAction,
  type EntityWriteDescription,
  type EntityWritePrimitive,
  type OperationContext,
  type OperationSchema,
} from "../packages/contracts/operations/src/index.ts";
import { entityInputs } from "../packages/entity-runtime/src/entity-inputs.ts";
import { relationInputs } from "../packages/entity-runtime/src/relation-inputs.ts";
import { schemaView, type EntitySchema } from "../packages/entity-runtime/src/schema.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { writeSchema } from "../plugins/data/graph-operations/src/graph-operations.operation-schemas.ts";
import { typesOperation } from "../plugins/data/graph-operations/src/types.ts";
import { writeOperation } from "../plugins/data/graph-operations/src/write.ts";
import { schema as stateSchema } from "../plugins/entity/state/src/schema.ts";
import { schema as transitionSchema } from "../plugins/entity/transition/src/schema.ts";
import { schema as testCaseSchema } from "../plugins/entity/test-case/src/schema.ts";
import { schema as acceptanceCriterionSchema } from "../plugins/entity/acceptance-criterion/src/schema.ts";
import { schema as roleSchema } from "../plugins/entity/role/src/schema.ts";
import { schema as useCaseSchema } from "../plugins/entity/use-case/src/schema.ts";
import { schema as requirementSchema } from "../plugins/entity/requirement/src/schema.ts";
import { schema as stateEventSchema } from "../plugins/entity/state-event/src/schema.ts";
import { schema as statementSchema } from "../plugins/entity/statement/src/schema.ts";
import { schema as quoteSchema } from "../plugins/entity/quote/src/schema.ts";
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
  statementSchema,
  quoteSchema,
];

function stubBackend(): Graph {
  return {
    digestNewBinding: () => Promise.resolve("a".repeat(64)),
    atomic: async (_scope: Scope, _signal: AbortSignal, run: () => Promise<unknown>) => {
      await run();
      return { outcome: "rolled_back" as const, preview: true };
    },
  } as unknown as Graph;
}

function buildRegistry() {
  const visible = new Map<string, EntitySchemaMetadata>();
  const writes = new Map<string, Readonly<Partial<Record<EntityWriteAction, EntityWriteDescription>>>>();
  const primitives = new Map<string, EntityWritePrimitive>();

  const register = (type: string, action: EntityWriteAction, operation: string, inputSchema: OperationSchema) => {
    const existing = writes.get(type) ?? {};
    writes.set(type, { ...existing, [action]: { operation, inputSchema } });
    const parse = validator.compile(inputSchema);
    primitives.set(`${type}.${action}`, {
      parse: (raw) => {
        parse(raw);
        return raw;
      },
      write: () => Promise.resolve({ outcome: "committed", value: { entity: { id: `${type}-1`, version: 1 } } }),
    });
  };

  for (const s of standardSchemas) {
    visible.set(s.prefix, schemaView(s) as unknown as EntitySchemaMetadata);
    const inputs = entityInputs(s);
    const rels = relationInputs(s);
    register(s.prefix, "create", `${s.prefix}.create`, inputs.create);
    register(s.prefix, "update", `${s.prefix}.update`, inputs.update);
    register(s.prefix, "relation.link", `${s.prefix}.relation.link`, rels.link as unknown as OperationSchema);
    register(s.prefix, "relation.unlink", `${s.prefix}.relation.unlink`, rels.unlink as unknown as OperationSchema);
  }
  visible.set("state-machine", { title: "State machine" });
  visible.set("file", { title: "File" });
  visible.set("software-system", { title: "Software system" });
  visible.set("product", { title: "Product" });
  visible.set("organization", { title: "Organization" });
  visible.set("team", { title: "Team" });
  visible.set("persona", { title: "Persona" });
  visible.set("feature", { title: "Feature" });
  visible.set("adr", ADR_TYPE_RULE as unknown as EntitySchemaMetadata);
  const adrRels = relationInputs(ADR_TYPE_RULE);
  register("adr", "create", "adr.create", adrCreateSchema as unknown as OperationSchema);
  register("adr", "update", "adr.update", adrUpdateSchema as unknown as OperationSchema);
  register("adr", "relation.link", "adr.relation.link", adrRels.link as unknown as OperationSchema);
  register("adr", "relation.unlink", "adr.relation.unlink", adrRels.unlink as unknown as OperationSchema);

  const context: OperationContext = {
    principal: { id: "tester" },
    workspaceId: "ws-test",
    revision: "1",
    opaque: undefined,
    signal: new AbortController().signal,
    audit: {
      actor: { id: "tester", kind: "agent", name: "Tester" },
      via: "cli",
      effectivePrincipal: { id: "tester", revision: "1", scope: { permissions: ["graph.read", "graph.write"] } },
    },
    visibleEntitySchemas: () => visible,
    canPlanEntityWrite: (type, action) => primitives.has(`${type}.${action}`),
    describeEntityWrites: (type) => writes.get(type) ?? {},
    resolveEntityWrite: (type, action) => primitives.get(`${type}.${action}`),
  };

  const writeOp = writeOperation(stubBackend(), (ctx) => ({
    scope: { workspace: ctx.workspaceId, actor: ctx.principal.id } as unknown as Scope,
    signal: ctx.signal,
  })) as unknown as {
    handler: (
      input: unknown,
      context: OperationContext,
    ) => Promise<{
      outcome: string;
      problems?: { code: string; path: string; reason: string; nextAction: string }[];
    }>;
  };

  return { context, writeOp };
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
    optional?: string[];
    requiredRelations?: Record<string, { count: number; targetTypes: string[]; dependsOn?: string }>;
    relationField?: string;
    native?: { operation: string; required: string[]; optional?: string[]; relationField?: string };
  }[];
  grounding?: {
    kinds: { kind: string; required: string[] }[];
    fields?: string[];
    publication?: { field?: string; values: string[] };
    allowedReferenceTargets?: Record<string, string[]>;
  };
};

async function describe(context: OperationContext, type: string): Promise<CompactDetail> {
  return (await typesOperation.handler({ type }, context)) as CompactDetail;
}

void test("compact types matches real write schemas and distinguishes generic vs native ADR", async () => {
  const { context } = buildRegistry();

  const state = await describe(context, "state");
  assert.ok(state.fields.some((f) => f.name === "ownerId" && f.required));
  const stateUpdate = state.actions?.find((a) => a.action === "update");
  assert.ok(stateUpdate?.required.includes("expectedVersion"), "graph.write update requires expectedVersion");
  assert.ok(!stateUpdate?.optional?.includes("expectedVersion"));

  const transition = await describe(context, "transition");
  const transitionCreate = transition.actions?.find((a) => a.action === "create");
  assert.ok(transitionCreate?.requiredRelations?.["transition-from"]);
  assert.equal(transitionCreate.requiredRelations["transition-from"].dependsOn, "state-belongs-to-machine");
  assert.ok(transitionCreate.requiredRelations["transition-to"]);

  const testCase = await describe(context, "test-case");
  assert.ok(testCase.fields.some((f) => f.name === "ownerId" && f.required));

  const ac = await describe(context, "acceptance-criterion");
  assert.ok(ac.fields.some((f) => f.name === "identifier" && f.generatedOnCreate === true && !f.required));
  const acCreate = ac.actions?.find((a) => a.action === "create");
  assert.ok(acCreate?.requiredRelations?.["verifies"]);
  assert.ok(acCreate.requiredRelations["verifies"].targetTypes.includes("requirement"));

  const role = await describe(context, "role");
  const roleCreate = role.actions?.find((a) => a.action === "create");
  assert.deepEqual(roleCreate?.requiredRelations?.["partOf"]?.targetTypes, [
    "product",
    "software-system",
    "organization",
    "team",
  ]);
  assert.ok(role.grounding?.kinds.some((k) => k.kind === "quote-ref"));
  assert.ok(!role.grounding?.fields?.includes("responsibilities"), "text-list field is not groundable");
  assert.ok(role.grounding?.fields?.includes("summary"));

  const useCase = await describe(context, "use-case");
  assert.ok(useCase.fields.some((f) => f.name === "identifier" && f.generatedOnCreate === true));
  assert.ok(!useCase.grounding?.fields?.includes("steps"), "step-list field is not groundable");
  assert.ok(useCase.grounding?.fields?.includes("goal"));
  const primary = useCase.prerequisites.find((p) => p.relation === "primaryActor");
  assert.ok(primary);
  assert.equal(primary.requiredWhen, "lifecycle");
  assert.deepEqual(primary.requiredFor, ["active", "fill"]);

  const stateEvent = await describe(context, "state-event");
  const transitionEvent = stateEvent.prerequisites.find((p) => p.relation === "transition-event");
  assert.ok(transitionEvent);
  assert.equal(transitionEvent.requiredWhen, "lifecycle");
  assert.deepEqual(transitionEvent.requiredFor, ["active"]);
  assert.equal(transitionEvent.direction, "in");
  assert.equal(transitionEvent.parent, true);

  const requirement = await describe(context, "requirement");
  assert.doesNotMatch(JSON.stringify(requirement), /"(?:schema|locales|schemaOperation|detail|requestId|evidence)":/);
  assert.deepEqual(
    requirement.grounding?.kinds.map((k) => k.kind),
    ["quote", "quote-ref", "citation", "structural"],
  );

  const adr = await describe(context, "adr");
  assert.ok(adr.fields.some((f) => f.name === "context" && f.required));
  assert.ok(adr.fields.some((f) => f.name === "decision" && f.required));
  assert.ok(adr.fields.some((f) => f.name === "status" && f.values?.includes("accepted")));
  const adrCreate = adr.actions?.find((a) => a.action === "create");
  assert.equal(adrCreate?.contract, "native");
  assert.equal(adrCreate?.operation, "adr.create");
  assert.ok(!adrCreate?.required.includes("requestId"), "generic route omits server-managed requestId");
  assert.ok(adrCreate?.native?.required.includes("requestId"), "native route keeps required requestId");
  const adrUpdate = adr.actions?.find((a) => a.action === "update");
  assert.ok(adrUpdate?.required.includes("expectedVersion"));
  assert.ok(adrUpdate?.native?.required.includes("requestId"));
  const adrLink = adr.actions?.find((a) => a.action === "relation.link");
  assert.equal(adrLink?.contract, "native");
  assert.equal(adrLink?.relationField, "relationType");
  assert.equal(adrLink?.native?.relationField, "relationType");
  assert.ok(adrLink?.native?.required.includes("requestId"));
  assert.deepEqual(adr.grounding?.publication, { field: "status", values: ["accepted"] });
});

void test("grounded graph.write reports unexpected fields inside create.input at /create/input/<field>", async () => {
  const { context, writeOp } = buildRegistry();
  const receipt = await writeOp.handler(
    {
      key: "alx-5856-grounded-extra",
      dryRun: true,
      create: {
        type: "requirement",
        input: { statement: "After saving, show a receipt.", unexpectedField: 1 },
        grounding: {
          kind: "quote",
          text: "I need a receipt.",
          author: "User",
          context: "Interview",
        },
      },
    },
    context,
  );
  assert.equal(receipt.outcome, "rolled_back");
  const extra = receipt.problems?.find((p) => p.code === "additionalProperties");
  assert.ok(extra, JSON.stringify(receipt.problems));
  assert.equal(extra.path, "/create/input/unexpectedField");
});

void test("state.update dry-run enforces expectedVersion matching discovery", async () => {
  const { context, writeOp } = buildRegistry();
  const receipt = await writeOp.handler(
    {
      key: "alx-5856-state-update-no-ver",
      dryRun: true,
      writes: [{ type: "state", action: "update", input: { id: "state-1", patch: { stateLabel: "Open" } } }],
    },
    context,
  );
  assert.equal(receipt.outcome, "rolled_back");
  assert.ok(receipt.problems?.some((p) => p.code === "expected_version_required"));
});

void test("grounded quote validation maps blank author to /create/grounding/author", async () => {
  const { context, writeOp } = buildRegistry();
  const receipt = await writeOp.handler(
    {
      key: "alx-5856-quote-blank-author",
      dryRun: true,
      create: {
        type: "requirement",
        input: { statement: "After saving, show a receipt." },
        grounding: {
          kind: "quote",
          text: "I need a receipt.",
          author: "   ",
          context: "Interview",
        },
      },
    },
    context,
  );
  assert.equal(receipt.outcome, "rolled_back");
  const authorProblem = receipt.problems?.find((p) => p.path === "/create/grounding/author");
  assert.ok(authorProblem, JSON.stringify(receipt.problems));
  assert.ok(!receipt.problems?.some((p) => p.path.startsWith("/create/grounding/input/")));
});

void test("batch types discovery scans visibleEntitySchemas only once", async () => {
  const { context } = buildRegistry();
  let schemaCalls = 0;
  const countingContext: OperationContext = {
    ...context,
    visibleEntitySchemas: () => {
      schemaCalls += 1;
      return context.visibleEntitySchemas?.() ?? new Map();
    },
  };
  const result = (await typesOperation.handler(
    { types: ["state", "transition", "test-case", "acceptance-criterion", "role", "use-case", "adr"] },
    countingContext,
  )) as { results: unknown[] };
  assert.equal(result.results.length, 7);
  assert.equal(schemaCalls, 1);
});
