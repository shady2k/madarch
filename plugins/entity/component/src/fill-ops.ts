import { entityId, keyRelation, unpackCreate } from "@madarch/entity-runtime";
import { operationActor, type OperationSpec } from "@madarch/contract-operations";
import { pickProv } from "./meta.ts";
import { createSchema } from "./input.operation-schemas.ts";
import { COMPONENT_SERVICE_KEY, createComponent, type ComponentEntity } from "./spec.ts";
import { checkedScope, loadByIds, safeApply, settle, type EntityRuntime, type EntitySnapshot } from "./store.ts";
import { reqString } from "./validators.ts";

export const componentId = (name: string, ownerId: string) => entityId("component", [name, ownerId]);

type CreateInput = ReturnType<typeof unpackCreate>;
function componentOwner(snapshot: EntitySnapshot<ComponentEntity>, id: string): string {
  if (snapshot.nodes.get(id)?.entityType !== "service") throw new Error("Expected a service owner for c4.component");
  return id;
}

function componentExisting(snapshot: EntitySnapshot<ComponentEntity>, input: CreateInput, id: string, upsert: boolean) {
  if (input.id !== undefined && input.id !== id) throw new Error("Component id is derived from its key");
  const existing = snapshot.entities.get(id);
  if (upsert && existing) return existing;
  if (snapshot.nodeIds.has(id)) throw new Error(`Entity already exists: ${id}`);
  return undefined;
}

async function buildFacts(rt: EntityRuntime, input: CreateInput, id: string, ownerId: string, actor: string) {
  const { ownerEvidence, ...data } = input.data;
  const entity = createComponent(data, id, actor, rt.now());
  const link = await keyRelation(COMPONENT_SERVICE_KEY, id, ownerId, entity);
  const provenance = ownerEvidence === undefined ? pickProv(data) : pickProv({ ...data, evidence: ownerEvidence });
  return { entity, relation: { ...link, ...provenance } };
}

export function createOp(rt: EntityRuntime, upsert = false): OperationSpec {
  return {
    name: upsert ? "component.upsert" : "component.create",
    description: upsert ? "Fill a missing component" : "Create a new component entity in the current graph",
    locales: upsert
      ? { en: { title: "Save component" }, ru: { title: "Сохранение компонента" } }
      : { en: { title: "Create component" }, ru: { title: "Создание компонента" } },
    permission: "component.write",
    inputSchema: createSchema,
    mode: "write",
    handler: async (raw, ctx) => {
      const input = unpackCreate(raw);
      checkedScope(rt, ctx);
      const rawOwner = input.data["ownerId"];
      if (typeof rawOwner !== "string") throw new Error("Expected a service owner for c4.component");
      const name = reqString(input.data, input.data["name"] == null ? "title" : "name");
      const id = await componentId(name, rawOwner);
      const { scope, signal, snapshot } = await loadByIds<ComponentEntity>(rt, ctx, "component", [
        `node:${id}`,
        `node:${rawOwner}`,
      ]);
      const ownerId = componentOwner(snapshot, rawOwner);
      const existing = componentExisting(snapshot, input, id, upsert);
      if (existing) return settle("committed", { entity: existing, unchanged: true });
      const { entity, relation } = await buildFacts(rt, input, id, ownerId, operationActor(ctx));
      const res = await safeApply(
        rt.backend,
        scope,
        input.requestId,
        [
          { kind: "node", value: entity },
          { kind: "edge", value: relation },
        ],
        signal,
      );
      return settle(res.outcome, { entity });
    },
  };
}
