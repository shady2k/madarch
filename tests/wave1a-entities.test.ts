import assert from "node:assert/strict";
import { it } from "node:test";
import { graph } from "../packages/contracts/graph/src/index.ts";
import { operations, type OperationContext } from "../packages/contracts/operations/src/index.ts";
import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createEntityFeature, entityFeature } from "../plugins/entity/feature/src/index.ts";
import { schema as featureSchema } from "../plugins/entity/feature/src/schema.ts";
import { createEntityGoal, entityGoal } from "../plugins/entity/goal/src/index.ts";
import { schema as goalSchema } from "../plugins/entity/goal/src/schema.ts";
import { createEntityNote, entityNote } from "../plugins/entity/note/src/index.ts";
import { schema as noteSchema } from "../plugins/entity/note/src/schema.ts";
import { createEntityOrganization, entityOrganization } from "../plugins/entity/organization/src/index.ts";
import { schema as organizationSchema } from "../plugins/entity/organization/src/schema.ts";
import { createEntityPersona, entityPersona } from "../plugins/entity/persona/src/index.ts";
import { schema as personaSchema } from "../plugins/entity/persona/src/schema.ts";
import { createEntityProduct, entityProduct } from "../plugins/entity/product/src/index.ts";
import { schema as productSchema } from "../plugins/entity/product/src/schema.ts";
import { createEntityRole, entityRole } from "../plugins/entity/role/src/index.ts";
import { schema as roleSchema } from "../plugins/entity/role/src/schema.ts";
import { createEntityTeam, entityTeam } from "../plugins/entity/team/src/index.ts";
import { schema as teamSchema } from "../plugins/entity/team/src/schema.ts";
import { createMemoryGraph, createTestHost } from "./dev-workspace-graph.ts";

const resolveScope = (context: OperationContext) => ({
  graphId: context.workspaceId,
  revision: context.revision,
  subject: context.principal.id,
});

const WAVE_1A = [
  {
    prefix: "product",
    token: entityProduct,
    create: createEntityProduct,
    schema: productSchema,
    idPrefix: "PROD",
    input: { name: "Madarch", summary: "Product charter" },
  },
  {
    prefix: "goal",
    token: entityGoal,
    create: createEntityGoal,
    schema: goalSchema,
    idPrefix: "GOAL",
    input: { name: "Launch dogfooding", summary: "End-to-end flow" },
  },
  {
    prefix: "persona",
    token: entityPersona,
    create: createEntityPersona,
    schema: personaSchema,
    idPrefix: undefined,
    input: { name: "Product owner", summary: "Defines goals" },
  },
  {
    prefix: "feature",
    token: entityFeature,
    create: createEntityFeature,
    schema: featureSchema,
    idPrefix: "FEAT",
    input: { name: "Declarative presets", summary: "Manifest recipes" },
  },
  {
    prefix: "organization",
    token: entityOrganization,
    create: createEntityOrganization,
    schema: organizationSchema,
    idPrefix: undefined,
    input: { name: "Acme", summary: "Customer org" },
  },
  {
    prefix: "team",
    token: entityTeam,
    create: createEntityTeam,
    schema: teamSchema,
    idPrefix: undefined,
    input: { name: "Platform", summary: "Owns core" },
  },
  {
    prefix: "role",
    token: entityRole,
    create: createEntityRole,
    schema: roleSchema,
    idPrefix: undefined,
    input: { name: "Reviewer", summary: "Reviews PRs" },
  },
  {
    prefix: "note",
    token: entityNote,
    create: createEntityNote,
    schema: noteSchema,
    idPrefix: undefined,
    input: { title: "Quick idea", body: "Try modular presets" },
  },
] as const;

type WaveEntry = (typeof WAVE_1A)[number];
type EntityRec = Record<string, unknown>;
type CreateRes = { outcome: string; value: { entity: EntityRec } };
type GetRes = { entity?: EntityRec; id?: unknown; entityType?: unknown };

function assertLocalesAndDag(entry: WaveEntry): void {
  assert.equal(entry.schema.dag, "root");
  for (const [lang, dict] of Object.entries(entry.schema.locales)) {
    const table = dict as Readonly<Record<string, string>>;
    for (const field of Object.keys(entry.schema.fields)) {
      const label = table[`field-${field}`];
      assert.ok(label && label.trim().length > 0, `${entry.prefix} ${lang} missing field-${field}`);
      assert.ok(!label.includes("(JSON)"), `${entry.prefix} ${lang} field-${field} contains (JSON)`);
    }
    for (const rel of new Set([...entry.schema.relations.out, ...entry.schema.relations.in])) {
      assert.ok(table[`rel-${rel}:forward`], `${entry.prefix} ${lang} missing rel-${rel}:forward`);
      assert.ok(table[`rel-${rel}:inverse`], `${entry.prefix} ${lang} missing rel-${rel}:inverse`);
    }
  }
}

async function verifyIsolatedCrud(entry: WaveEntry): Promise<void> {
  const plugin = entry.create({ resolveScope });
  const providers = [{ prefix: entry.prefix, owner: entry.prefix, token: entry.token }];
  const host = createTestHost("owner", "presentation", [`${entry.prefix}.read`, `${entry.prefix}.write`]);
  const kernel = createKernel({
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
    plugins: [
      createMemoryGraph().plugin,
      plugin,
      createOperations({ host, providers, validator: createContractValidator() }),
    ],
    grants: {
      "memory-graph": { read: [], provide: [graph] },
      operations: { read: [entry.token], provide: [operations] },
      [plugin.manifest.id]: { read: [graph], provide: plugin.manifest.provides },
    },
  });
  await kernel.start();
  try {
    await kernel.use(operations, async (api) => {
      assert.equal(api.describe(`${entry.prefix}.list`)?.collection?.idPrefix, entry.idPrefix);
      const res = (await api.invoke(`${entry.prefix}.create`, {
        requestId: `create-${entry.prefix}`,
        ...entry.input,
      })) as CreateRes;
      assert.equal(res.outcome, "committed");
      const created = res.value.entity;
      assert.ok(typeof created.id === "string" && created.id.startsWith(`${entry.prefix}-`));
      if (entry.idPrefix) assert.equal(created.identifier, `${entry.idPrefix}-001`);
      const fetched = (await api.invoke(`${entry.prefix}.get`, { id: created.id })) as GetRes;
      const record = fetched.entity ?? fetched;
      assert.equal(record.id, created.id);
      assert.equal(record.entityType, entry.prefix);
    });
  } finally {
    await kernel.stop();
  }
}

for (const entry of WAVE_1A) {
  void it(`wave 1A ${entry.prefix} starts in isolation with valid schema, locales, and CRUD`, async () => {
    assertLocalesAndDag(entry);
    await verifyIsolatedCrud(entry);
  });
}
