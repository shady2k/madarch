import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { mermaidRenderer, type RenderInput } from "../packages/contracts/renderer/src/index.ts";
import {
  authoringGuideBytes,
  defineOperation,
  MAX_AUTHORING_GUIDE_BYTES,
  localizeAuthoringGuide,
  readAuthoringGuide,
} from "../packages/contracts/operations/src/index.ts";
import { validateSchema } from "../packages/entity-runtime/src/schema.ts";
import { schema as roleSchema } from "../plugins/entity/role/src/schema.ts";
import { schema as requirementSchema } from "../plugins/entity/requirement/src/schema.ts";
import { schema as acceptanceSchema } from "../plugins/entity/acceptance-criterion/src/schema.ts";
import { ADR_TYPE_RULE as adrSchema } from "../plugins/entity/adr/src/spec.ts";
import { schema as domainSchema } from "../plugins/entity/domain/src/schema.ts";
import { schema as boundedSchema } from "../plugins/entity/bounded-context/src/schema.ts";
import { schema as softwareSchema } from "../plugins/entity/software-system/src/schema.ts";
import { COMPONENT_TYPE_RULE as componentSchema } from "../plugins/entity/component/src/spec.ts";
import { schema as runtimeSchema } from "../plugins/entity/runtime-scenario/src/schema.ts";
import { schema as crosscuttingSchema } from "../plugins/entity/crosscutting-concept/src/schema.ts";
import { schema as ruleSchema } from "../plugins/entity/rule/src/schema.ts";
import { schema as contractSchema } from "../plugins/entity/contract/src/schema.ts";
import { schema as apiOperationSchema } from "../plugins/entity/api-operation/src/schema.ts";
import { schema as externalSystemSchema } from "../plugins/entity/external-system/src/schema.ts";
import { schema as serviceSchema } from "../plugins/entity/service/src/schema.ts";
import { schema as stateMachineSchema } from "../plugins/entity/state-machine/src/schema.ts";
import { schema as riskSchema } from "../plugins/entity/risk/src/schema.ts";
import { schema as defectSchema } from "../plugins/entity/defect/src/schema.ts";
import { schema as technicalDebtSchema } from "../plugins/entity/technical-debt/src/schema.ts";
import { schema as incidentSchema } from "../plugins/entity/incident/src/schema.ts";
import { TASK_TYPE_RULE as taskSchema } from "../plugins/entity/task/src/spec.ts";
import { schema } from "../plugins/entity/use-case/src/schema.ts";
import { authoringGuideProjection } from "../plugins/fill/agent/src/prompt.ts";
import { runCli } from "../plugins/interface/cli/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createEntitySoftwareSystem, entitySoftwareSystem } from "../plugins/entity/software-system/src/index.ts";
import { createEntityUseCase, entityUseCase } from "../plugins/entity/use-case/src/index.ts";
import { createMermaid } from "../plugins/renderer/mermaid/src/index.ts";
import { resolveScope, withOperationsApi } from "./wiki-data-operations.ts";

import { graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import { z } from "zod";
import {
  entityCalls,
  entityDetailReply,
  entityWriteReply,
  type EntityCall,
} from "../test-support/entity-test-operations.ts";

const unsafeLabel = 'Read "#lt;" <value> |\nend; %% comment :';
const participants = [
  { id: "a-b", label: unsafeLabel, href: "/entities/caller", targetRef: "role:caller" },
  { id: "a_b", label: "Service", targetRef: "software-system:service" },
];
const steps = [
  { id: "reply", order: 20, from: "a_b", to: "a-b", label: "Reply", href: "javascript:invalid" },
  { id: "request", order: 10, from: "a-b", to: "a_b", label: unsafeLabel, href: "/operation/read", title: "Read" },
];
const renamed = [
  ...steps.map((step) => ({ ...step, label: `Renamed ${step.label}` })),
  { id: "plain", order: 30, label: "Open the saved scenario" },
];
const useCaseDetail = entityDetailReply.and(z.object({ entity: z.object({ version: z.number() }) }));
const useCaseCreate = defineOperation<GraphRow, z.infer<typeof entityWriteReply>>("use-case.create", (raw) =>
  entityWriteReply.parse(raw),
);
const useCaseGet = defineOperation<GraphRow, z.infer<typeof useCaseDetail>>("use-case.get", (raw) =>
  useCaseDetail.parse(raw),
);
const useCaseUpdate = defineOperation<GraphRow, GraphRow>("use-case.update", (raw) => graphRow.parse(raw));
const useCaseUpsert = defineOperation<GraphRow, GraphRow>("use-case.upsert", (raw) => graphRow.parse(raw));
const useCaseSchema = defineOperation<GraphRow, GraphRow>("use-case.schema", (raw) => graphRow.parse(raw));
const systemCreate = defineOperation<GraphRow, z.infer<typeof entityWriteReply>>("software-system.create", (raw) =>
  entityWriteReply.parse(raw),
);
const systemSchema = defineOperation<GraphRow, GraphRow>("software-system.schema", (raw) => graphRow.parse(raw));

async function verifyLegacyStatus(invoke: EntityCall, entity: z.infer<typeof useCaseDetail>["entity"]) {
  assert.equal(entity.status, undefined);
  await invoke(useCaseUpdate, {
    requestId: "set-status",
    id: entity.id,
    expectedVersion: entity.version,
    patch: { status: "active" },
  });
  const updated = await invoke(useCaseGet, { id: entity.id });
  assert.equal(updated.entity.status, "active");
  assert.equal(updated.entity.steps, entity.steps);
}

void test("use-case writes accept scenarios without steps and preserve validated diagram IDs across renames", async () => {
  await withOperationsApi(
    [
      ["use-case", entityUseCase, createEntityUseCase({ resolveScope })],
      ["software-system", entitySoftwareSystem, createEntitySoftwareSystem({ resolveScope })],
    ],
    async (api) => {
      const invoke = entityCalls(api);
      const system = await invoke(systemCreate, { requestId: "system", name: "Example" });
      const common = {
        ownerId: system.value.entity.id,
        goal: "Read a value",
        participants: JSON.stringify(participants),
      };

      const data = {
        ...common,
        requestId: "current",
        name: "Current",
        identifier: "NEW",
        steps: JSON.stringify(steps),
      };
      await assert.rejects(invoke(useCaseCreate, { ...data, unexpected: true }), /Invalid input/);
      const fresh = await invoke(useCaseCreate, data);
      const { id } = fresh.value.entity;
      await invoke(useCaseUpdate, { requestId: "rename", id, patch: { steps: JSON.stringify(renamed) } });
      const result = await invoke(useCaseGet, { id });
      assert.equal(result.entity.steps, JSON.stringify(renamed));
      assert.equal(result.entity.participants, data.participants);
      await verifyLegacyStatus(invoke, result.entity);
      await assert.rejects(
        invoke(useCaseUpdate, { requestId: "bad", id, patch: { steps: JSON.stringify([steps[0], steps[0]]) } }),
        /Invalid input/,
      );
      await assert.rejects(
        invoke(useCaseUpsert, { ...data, requestId: "bad-upsert", participants: "{" }),
        /Invalid input/,
      );
      await assert.rejects(
        invoke(useCaseCreate, {
          ...data,
          requestId: "missing-target-ref",
          identifier: "NO-REF",
          participants: JSON.stringify([{ id: "actor", label: "Actor" }]),
        }),
        /Invalid input/,
      );
      await assert.rejects(
        invoke(useCaseUpdate, {
          requestId: "blank-target-ref",
          id,
          patch: { participants: JSON.stringify([{ id: "actor", label: "Actor", targetRef: "   " }]) },
        }),
        /Invalid input/,
      );
    },
  );
});

async function assertFlowchartBindings(render: (input: Omit<RenderInput, "format">) => Promise<Document>) {
  const nodes = participants.map((p) => ({ ...p, kind: "service" }));
  const [, request] = steps;
  assert.ok(request);
  const label = "Read <value> & status";
  const title = "Latency < 100ms";
  const flow = await render({ nodes, edges: [{ ...request, label, title }] });
  const edge = flow.querySelector('path[data-diagram-id="request"]');
  assert.equal(edge?.getAttribute("data-diagram-href"), "/operation/read");
  assert.equal(edge.getAttribute("data-diagram-title"), title);
  assert.equal(flow.querySelector(".edgeLabel .label")?.textContent.trim(), label);
}

void test("Mermaid renders safe, stable flowchart and sequence bindings", { timeout: 20_000 }, async () => {
  const plugin = createMermaid();
  const kernel = createKernel({
    plugins: [plugin],
    grants: { mermaid: { read: [], provide: [mermaidRenderer] } },
  });
  await kernel.start();
  try {
    const render = async (input: Omit<RenderInput, "format">) => {
      const result = await kernel.use(mermaidRenderer, (api) => api.render({ format: "mermaid", ...input }));
      assert.equal(result.status, "ok", JSON.stringify(result.diagnostics));
      assert.ok(result.svg);
      assert.doesNotMatch(result.source, /\nend;/);
      if (input.edges) assert.match(result.svg, /data-diagram-title="Latency &lt; 100ms"/);
      return new DOMParser().parseFromString(result.svg, "image/svg+xml");
    };
    await assertFlowchartBindings(render);

    for (const label of [unsafeLabel, "Renamed"]) {
      const sequence = await render({ sequence: { participants, steps: steps.map((step) => ({ ...step, label })) } });
      const actor = sequence.querySelector('[data-et="participant"][data-diagram-id="a-b"]');
      assert.equal(actor?.getAttribute("data-diagram-href"), "/entities/caller");
      const arrows = [...sequence.querySelectorAll('[data-et="message"]:not(.messageText)')];
      assert.deepEqual(
        arrows.map((arrow) => arrow.getAttribute("data-diagram-id")),
        ["request", "reply"],
      );
      assert.equal(arrows[0]?.getAttribute("data-diagram-href"), "/operation/read");
      assert.equal(arrows[1]?.hasAttribute("data-diagram-href"), false);
    }
  } finally {
    await kernel.stop();
  }
});

void test("use-case.schema and software-system.schema publish their own guides", async () => {
  await withOperationsApi(
    [
      ["use-case", entityUseCase, createEntityUseCase({ resolveScope })],
      ["software-system", entitySoftwareSystem, createEntitySoftwareSystem({ resolveScope })],
    ],
    async (api) => {
      const invoke = entityCalls(api);
      const result = await runCli(["invoke", useCaseSchema.name, "{}", "--json"], {
        operations: { list: () => [useCaseSchema.name], describe: () => undefined, invoke: api.invoke },
      });
      assert.equal(result.exitCode, 0);
      const envelope = result.output as { ok: true; data: unknown };
      assert.equal(envelope.ok, true);
      const pilot = graphRow.parse(envelope.data);
      const system = await invoke(systemSchema, {});
      assert.ok(pilot.authoringGuide);
      const guide = readAuthoringGuide(pilot.authoringGuide);
      assert.ok(guide?.locales.en.hints["steps[].label"]);
      assert.ok(guide.locales.ru.hints["steps[].label"]);
      assert.ok(readAuthoringGuide(system.authoringGuide)?.locales.ru.hints.description);
    },
  );
});

void test("authoring guide enforces matching declared paths, complete locales and a byte limit", () => {
  const { authoringGuide } = validateSchema(schema);
  assert.ok(authoringGuide);
  assert.equal(localizeAuthoringGuide(authoringGuide, "ru-RU"), authoringGuide.locales.ru);
  assert.equal(localizeAuthoringGuide(authoringGuide, "pt-BR"), authoringGuide.locales.en);
  const { en, ru } = authoringGuide.locales;
  const invalid = { "steps[].unknown": "Incorrect path" };
  assert.throws(
    () =>
      validateSchema({
        ...schema,
        authoringGuide: {
          fallback: "en",
          locales: {
            en: { ...en, hints: invalid },
            ru: { ...ru, hints: invalid },
          },
        },
      }),
    /field paths/,
  );
  assert.equal(readAuthoringGuide({ fallback: "en", locales: { en } }), undefined);
  assert.throws(
    () =>
      validateSchema({
        ...schema,
        authoringGuide: {
          fallback: "en",
          locales: {
            en,
            ru: { ...ru, example: "я".repeat(3000) },
          },
        },
      }),
    /bounded/,
  );
});

void test("fill projects one locale and caps the total added guide payload", () => {
  const { authoringGuide } = validateSchema(schema);
  assert.ok(authoringGuide);
  const project = authoringGuideProjection("ru");
  const raw = { kind: schema.kind, authoringGuide };
  const results = Array.from({ length: 8 }, () => project(raw));
  const first = results[0];
  assert.deepEqual(first?.authoringGuide, {
    hints: authoringGuide.locales.ru.hints,
    avoid: authoringGuide.locales.ru.avoid,
  });
  assert.ok(results.some((result) => !Object.hasOwn(result, "authoringGuide")));
  assert.ok(
    results
      .filter((result) => Object.hasOwn(result, "authoringGuide"))
      .reduce((bytes, result) => bytes + authoringGuideBytes({ authoringGuide: result.authoringGuide }), 0) <= 4096,
  );
  assert.deepEqual(project({ kind: "doc.software-system" }), { kind: "doc.software-system" });
});

void test("all eleven wave-two schemas publish bounded, bilingual guidance for declared fields", () => {
  for (const descriptor of [
    roleSchema,
    requirementSchema,
    acceptanceSchema,
    adrSchema,
    domainSchema,
    boundedSchema,
    softwareSchema,
    componentSchema,
    runtimeSchema,
    crosscuttingSchema,
    ruleSchema,
  ]) {
    const raw = "authoringGuide" in descriptor ? descriptor.authoringGuide : undefined;
    const guide = readAuthoringGuide(raw);
    assert.ok(guide, descriptor.kind);
    assert.ok(authoringGuideBytes(raw) <= MAX_AUTHORING_GUIDE_BYTES, descriptor.kind);
    const paths = Object.keys(guide.locales.en.hints).sort();
    assert.deepEqual(paths, Object.keys(guide.locales.ru.hints).sort(), descriptor.kind);
    const fields: readonly string[] = Array.isArray(descriptor.fields)
      ? descriptor.fields
      : Object.keys(descriptor.fields);
    for (const path of paths) assert.ok(fields.includes(path), `${descriptor.kind}: ${path}`);
  }
});

void test("all ten wave-3B schemas publish bounded, bilingual guidance for declared fields", () => {
  for (const descriptor of [
    contractSchema,
    apiOperationSchema,
    externalSystemSchema,
    serviceSchema,
    stateMachineSchema,
    riskSchema,
    defectSchema,
    technicalDebtSchema,
    incidentSchema,
  ]) {
    validateSchema(descriptor);
  }
  for (const descriptor of [
    contractSchema,
    apiOperationSchema,
    externalSystemSchema,
    serviceSchema,
    stateMachineSchema,
    riskSchema,
    defectSchema,
    technicalDebtSchema,
    incidentSchema,
    taskSchema,
  ]) {
    const raw = "authoringGuide" in descriptor ? descriptor.authoringGuide : undefined;
    const guide = readAuthoringGuide(raw);
    assert.ok(guide, descriptor.kind);
    assert.ok(authoringGuideBytes(raw) <= MAX_AUTHORING_GUIDE_BYTES, descriptor.kind);
    const paths = Object.keys(guide.locales.en.hints).sort();
    assert.deepEqual(paths, Object.keys(guide.locales.ru.hints).sort(), descriptor.kind);
    const fields: readonly string[] = Array.isArray(descriptor.fields)
      ? descriptor.fields
      : Object.keys(descriptor.fields);
    for (const path of paths) assert.ok(fields.includes(path), `${descriptor.kind}: ${path}`);
  }
});
