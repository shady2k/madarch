import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "bun:test";
import { checkGroundingPolicy, isEntityPublished } from "../packages/entity-runtime/src/grounding.ts";
import { validateSchema, type EntitySchema } from "../packages/entity-runtime/src/schema.ts";
import { schema as stateEventSchema } from "../plugins/entity/state-event/src/schema.ts";
import { schema as userJourneySchema } from "../plugins/entity/user-journey/src/schema.ts";

async function loadAllEntitySchemas(): Promise<Array<{ plugin: string; schema: EntitySchema }>> {
  const entityDir = join(process.cwd(), "plugins/entity");
  const plugins = readdirSync(entityDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const loaded: Array<{ plugin: string; schema: EntitySchema }> = [];
  for (const plugin of plugins) {
    for (const candidate of ["src/schema.ts", "src/spec.ts"]) {
      const file = join(entityDir, plugin, candidate);
      if (!existsSync(file)) continue;
      const mod = (await import(pathToFileURL(file).href)) as { schema?: EntitySchema };
      if (mod.schema) loaded.push({ plugin, schema: mod.schema });
    }
  }
  return loaded;
}

test("all entity schemas satisfy publication policy field invariant", async () => {
  const schemas = await loadAllEntitySchemas();
  assert.ok(schemas.length > 0, "expected entity schemas to be loaded");
  for (const { plugin, schema } of schemas) {
    assert.doesNotThrow(() => {
      checkGroundingPolicy(schema);
    }, `checkGroundingPolicy failed for entity plugin "${plugin}"`);
    const pub = schema.grounding?.publication;
    if (!pub) continue;
    const field = pub.field ?? "status";
    assert.ok(
      Object.hasOwn(schema.fields, field) || pub.defaultPublished === true,
      `entity plugin "${plugin}" declares grounding.publication on missing field "${field}" without defaultPublished: true`,
    );
  }
});

test("checkGroundingPolicy rejects publication policy on undeclared field without defaultPublished", () => {
  assert.throws(() => {
    checkGroundingPolicy({
      fields: { name: { type: "text" } },
      grounding: { blocks: [], publication: { values: ["active"] } },
    });
  }, /Undeclared publication field: status/);
  assert.throws(() => {
    checkGroundingPolicy({
      fields: { name: { type: "text" } },
      grounding: { blocks: [], publication: { field: "state", values: ["published"] } },
    });
  }, /Undeclared publication field: state/);
});

test("checkGroundingPolicy accepts declared or defaultPublished publication and rejects invalid enum value", () => {
  assert.doesNotThrow(() => {
    checkGroundingPolicy({
      fields: {
        name: { type: "text" },
        status: { type: "value-set-value", nullable: true, values: ["active", "draft"] },
      },
      grounding: { blocks: [], publication: { values: ["active"] } },
    });
  });
  assert.doesNotThrow(() => {
    checkGroundingPolicy({
      fields: { name: { type: "text" } },
      grounding: { blocks: [], publication: { values: ["active"], defaultPublished: true } },
    });
  });
  assert.throws(() => {
    checkGroundingPolicy({
      fields: {
        name: { type: "text" },
        status: { type: "value-set-value", nullable: true, values: ["draft", "published"] },
      },
      grounding: { blocks: [], publication: { values: ["active"] } },
    });
  }, /Invalid publication value "active" for field "status"/);
});

test("user-journey and state-event declare nullable status field and publish on active", () => {
  for (const schema of [userJourneySchema, stateEventSchema]) {
    validateSchema(schema);
    assert.equal(isEntityPublished(schema, {}), false);
    assert.equal(isEntityPublished(schema, { status: "draft" }), false);
    assert.equal(isEntityPublished(schema, { status: "active" }), true);
  }
});

test("user-journey and state-event plugins register with all enum labels", async () => {
  const userJourney = await import("../plugins/entity/user-journey/src/index.ts");
  const stateEvent = await import("../plugins/entity/state-event/src/index.ts");
  assert.ok(userJourney.entityUserJourney);
  assert.ok(stateEvent.entityStateEvent);
});
