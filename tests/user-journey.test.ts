import { z } from "zod";
import {
  defineEntityTestOperation,
  entityTestOperations,
  type EntityCall,
  entityCalls,
} from "../test-support/entity-test-operations.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { authoringGuideBytes, MAX_AUTHORING_GUIDE_BYTES } from "../packages/contracts/operations/src/index.ts";
import { validateSchema } from "../packages/entity-runtime/src/schema.ts";
import { createEntityRole, entityRole } from "../plugins/entity/role/src/index.ts";
import { createEntitySoftwareSystem, entitySoftwareSystem } from "../plugins/entity/software-system/src/index.ts";
import { createEntityUseCase, entityUseCase } from "../plugins/entity/use-case/src/index.ts";
import { createEntityUserJourney, entityUserJourney } from "../plugins/entity/user-journey/src/index.ts";
import { schema } from "../plugins/entity/user-journey/src/schema.ts";
import { resolveScope, withOperationsApi } from "./wiki-data-operations.ts";

const systemCreate = entityTestOperations("software-system").create;
const roleCreate = entityTestOperations("role").create;
const useCaseCreate = entityTestOperations("use-case").create;
const journey = entityTestOperations("user-journey");
const journeyGet = defineEntityTestOperation(
  "user-journey.get",
  z.object({
    outgoing: z.array(
      z.object({
        relationType: z.string(),
        toId: z.string(),
        order: z.number().optional(),
        note: z.string().optional(),
        label: z.string().optional(),
      }),
    ),
  }),
);

void test("user journey publishes field guidance in both locales within the byte limit", () => {
  const { authoringGuide } = validateSchema(schema);
  assert.ok(authoringGuide);
  for (const locale of ["en", "ru"] as const) {
    assert.deepEqual(Object.keys(authoringGuide.locales[locale].hints), Object.keys(schema.fields));
  }
  assert.ok(authoringGuideBytes(authoringGuide) <= MAX_AUTHORING_GUIDE_BYTES);
});

async function setupJourney(call: EntityCall) {
  const {
    value: { entity: system },
  } = await call(systemCreate, {
    requestId: "system",
    name: "Source manager",
  });
  const {
    value: { entity: actor },
  } = await call(roleCreate, {
    requestId: "actor",
    name: "Analyst",
    requiredRelations: { partOf: [system.id] },
  });
  const createCase = async (identifier: string, name: string) => {
    const result = await call(useCaseCreate, {
      ownerId: system.id,
      requestId: identifier,
      identifier,
      name,
      goal: name,
      participants: JSON.stringify([{ id: "analyst", label: "Analyst" }]),
    });
    return result.value.entity.id;
  };
  const connect = await createCase("UC-001", "Connect a source");
  const populate = await createCase("UC-002", "Populate the graph");
  return { actor, connect, populate };
}

async function assertJourney(call: EntityCall, routeId: string, actorId: string, connect: string, populate: string) {
  const result = await call(journeyGet, { id: routeId });
  assert.equal(result.outgoing.find((edge) => edge.relationType === "primaryActor")?.toId, actorId);
  const cases = result.outgoing.filter((edge) => edge.relationType === "journey-use-case");
  assert.deepEqual(
    cases.map(({ toId, order, label, note }) => [toId, order, label, note]),
    [
      [connect, 10, "Connect a source (UC-001)", undefined],
      [populate, 20, "Populate the graph (UC-002)", "If the source is reachable"],
    ],
  );
}

void test("routes link a primary actor and return existing use cases in route order with branch notes", async () => {
  await withOperationsApi(
    [
      ["software-system", entitySoftwareSystem, createEntitySoftwareSystem({ resolveScope })],
      ["role", entityRole, createEntityRole({ resolveScope })],
      ["use-case", entityUseCase, createEntityUseCase({ resolveScope })],
      ["user-journey", entityUserJourney, createEntityUserJourney({ resolveScope })],
    ],
    async (api) => {
      const call = entityCalls(api);
      const { actor, connect, populate } = await setupJourney(call);
      const fields = { identifier: "UJ-001", name: "Onboard a source", outcome: "The source has a populated graph" };
      await assert.rejects(call(journey.create, { requestId: "no-actor", ...fields }));
      const {
        value: { entity: route },
      } = await call(journey.create, {
        requestId: "journey",
        ...fields,
        requiredRelations: { primaryActor: [actor.id] },
      });
      const link = (requestId: string, toId: string, extra = {}) =>
        call(journey.link, {
          requestId,
          relationType: "journey-use-case",
          fromId: route.id,
          toId,
          ...extra,
        });
      await assert.rejects(link("invalid-target", actor.id, { order: 1 }));
      await assert.rejects(link("missing-order", connect));
      await link("populate", populate, { order: 20, note: "If the source is reachable" });
      await link("connect", connect, { order: 10 });
      await assertJourney(call, route.id, actor.id, connect, populate);
    },
  );
});
