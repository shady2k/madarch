import { z } from "zod";
import { graphValue } from "../packages/contracts/graph/src/index.ts";
import { defineEntityTestOperation } from "../test-support/entity-test-operations.ts";
import { type GraphRow } from "../packages/contracts/graph/src/index.ts";
import { entityRegressionCalls, entityRegressionOps } from "../test-support/entity-regression-operations.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { it } from "node:test";
import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import { graph } from "../packages/contracts/graph/src/index.ts";
import { operations, type OperationContext } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import * as handoff from "../plugins/entity/handoff/src/index.ts";
import * as hypothesis from "../plugins/entity/hypothesis/src/index.ts";
import * as practice from "../plugins/entity/practice/src/index.ts";
import * as risk from "../plugins/entity/risk/src/index.ts";
import * as skill from "../plugins/entity/skill/src/index.ts";
import * as technicalDebt from "../plugins/entity/technical-debt/src/index.ts";
import * as userStory from "../plugins/entity/user-story/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraph, createTestHost } from "./dev-workspace-graph.ts";

type Rec = GraphRow;
const schemaInfo = z.object({
  entityType: z.string(),
  idPrefix: z.string().optional(),
  dag: z.object({ root: z.boolean(), dependencies: graphValue.array() }),
  fields: z.string().array(),
  relations: z.object({ out: z.string().array(), in: z.string().array() }),
  locales: z.object({ en: z.record(z.string(), z.string()), ru: z.record(z.string(), z.string()) }),
  baseAttributes: z.string().array(),
  titleField: z.string(),
  summaryField: z.string().optional(),
});
type SchemaInfo = z.infer<typeof schemaInfo>;
const waveSchema = (name: string) => defineEntityTestOperation(name, schemaInfo);

type Entry = readonly [
  string,
  typeof userStory.entityUserStory,
  typeof userStory.createEntityUserStory,
  string | undefined,
  Rec,
];

const WAVE1C_PLUGINS: readonly Entry[] = [
  [
    "user-story",
    userStory.entityUserStory,
    userStory.createEntityUserStory,
    "US",
    {
      title: "Track product story",
      asA: "Product manager",
      iWant: "link stories to features",
      soThat: "scope is clear",
    },
  ],
  [
    "hypothesis",
    hypothesis.entityHypothesis,
    hypothesis.createEntityHypothesis,
    "HYP",
    { title: "Faster onboarding", statement: "Templates cut setup time", successCriterion: "Median setup < 5m" },
  ],
  [
    "risk",
    risk.entityRisk,
    risk.createEntityRisk,
    "RISK",
    { title: "Schema drift", likelihood: "medium", impact: "high", mitigation: "Run DAG gate in CI" },
  ],
  [
    "technical-debt",
    technicalDebt.entityTechnicalDebt,
    technicalDebt.createEntityTechnicalDebt,
    "DEBT",
    { title: "Legacy adapter", severity: "medium", remediation: "Replace with plugin contract" },
  ],
  [
    "practice",
    practice.entityPractice,
    practice.createEntityPractice,
    "PRAC",
    { title: "Box-only checks", scope: "engineering", summary: "Run builds and tests inside Nomad boxes" },
  ],
  [
    "skill",
    skill.entitySkill,
    skill.createEntitySkill,
    undefined,
    { name: "diagnose-bug", source: "shady2k/skills", skillVersion: "1.0.0" },
  ],
  [
    "handoff",
    handoff.entityHandoff,
    handoff.createEntityHandoff,
    undefined,
    { title: "Slice 1C handoff", fromSession: "s-1", toSession: "s-2", nextAction: "Run review" },
  ],
];

const scope = (ctx: OperationContext) => ({
  graphId: ctx.workspaceId,
  revision: ctx.revision,
  subject: ctx.principal.id,
});

async function bootSingle(entry: Entry) {
  const [prefix, token, create] = entry;
  const harness = createMemoryGraph();
  const plugin = create({ resolveScope: scope });
  const host = createTestHost(`owner:${prefix}`, prefix, [`${prefix}.read`, `${prefix}.write`]);
  const kernel = createKernel({
    plugins: [
      harness.plugin,
      plugin,
      createOperations({ validator: createContractValidator(), host, providers: [{ prefix, owner: prefix, token }] }),
    ],
    grants: {
      "memory-graph": { read: [], provide: [graph] },
      [plugin.manifest.id]: { read: [graph], provide: plugin.manifest.provides },
      operations: { read: [token], provide: [operations] },
    },
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
  });
  await kernel.start();
  const call = entityRegressionCalls(kernel);
  return { kernel, call };
}

function assertLocales(prefix: string, schema: SchemaInfo): void {
  const enKeys = Object.keys(schema.locales.en).sort();
  const ruKeys = Object.keys(schema.locales.ru).sort();
  assert.deepEqual(enKeys, ruKeys, `${prefix}: locale keys mismatch`);
  for (const [lang, dict] of [
    ["en", schema.locales.en],
    ["ru", schema.locales.ru],
  ] as const) {
    for (const [key, value] of Object.entries(dict)) {
      assert.ok(value.trim().length > 0, `${prefix}: empty ${lang} value for ${key}`);
      assert.ok(!/\(JSON\)/i.test(value), `${prefix}: forbidden (JSON) suffix in ${lang}.${key}`);
    }
  }
  for (const field of schema.fields) {
    assert.ok(`field-${field}` in schema.locales.en, `${prefix}: missing locale for field ${field}`);
  }
  for (const rel of new Set([...schema.relations.out, ...schema.relations.in])) {
    assert.ok(`rel-${rel}:forward` in schema.locales.en, `${prefix}: missing forward locale for ${rel}`);
    assert.ok(`rel-${rel}:inverse` in schema.locales.en, `${prefix}: missing inverse locale for ${rel}`);
  }
}

async function verifySinglePlugin(entry: Entry, seenPrefixes: Set<string>): Promise<void> {
  const [prefix, , , expectedPrefix, sample] = entry;
  const manifestPath = path.resolve(process.cwd(), "plugins/entity", prefix, "package.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
    madarch?: { id?: string; requires?: Array<{ name: string; version: string }> };
  };
  assert.equal(manifest.madarch?.id, prefix);
  assert.deepEqual(manifest.madarch.requires, [{ name: "graph", version: "1.0.0" }]);

  const env = await bootSingle(entry);
  try {
    const schema = await env.call(waveSchema(`${prefix}.schema`), {});
    assert.equal(schema.entityType, prefix);
    assert.equal(schema.idPrefix, expectedPrefix);
    assert.equal(schema.dag.root, true);
    assert.deepEqual(schema.dag.dependencies, []);
    assert.ok(schema.fields.includes(schema.titleField));
    if (schema.summaryField) assert.ok(schema.fields.includes(schema.summaryField));
    assertLocales(prefix, schema);

    if (expectedPrefix) {
      assert.ok(!seenPrefixes.has(expectedPrefix), `Duplicate idPrefix: ${expectedPrefix}`);
      seenPrefixes.add(expectedPrefix);
    }

    const created = await env.call(entityRegressionOps.create(`${prefix}.create`), {
      requestId: `create-${prefix}`,
      ...sample,
    });
    assert.equal(created.outcome, "committed");
    assert.ok(created.value.entity.id.startsWith(`${prefix}-`));
    if (expectedPrefix) assert.equal(created.value.entity.identifier, `${expectedPrefix}-001`);

    const listed = await env.call(entityRegressionOps.list(`${prefix}.list`), {});
    assert.equal(listed.total, 1);
  } finally {
    await env.kernel.stop();
  }
}

void it("boots each of the 7 wave 1C entity plugins in isolation with valid schema and locales", async () => {
  const seenPrefixes = new Set<string>();
  for (const entry of WAVE1C_PLUGINS) await verifySinglePlugin(entry, seenPrefixes);
  assert.deepEqual([...seenPrefixes].sort(), ["DEBT", "HYP", "PRAC", "RISK", "US"]);
});
