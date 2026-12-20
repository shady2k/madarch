import { entityId, keyRelation } from "@madarch/entity-runtime";
import type { OperationSpec } from "@madarch/contract-operations";
import { pickProv } from "./meta.ts";
import { createSchema, keySchema } from "./schemas.ts";
import { COMPONENT_SERVICE_KEY, createComponent, type ComponentEntity } from "./spec.ts";
import { loadSnapshot, safeApply, settle, type EntityRuntime, type EntitySnapshot } from "./store.ts";
const componentId = (name: unknown, ownerId: unknown) => entityId("component", [name, ownerId]);

export function resolveOp(rt: EntityRuntime): OperationSpec {
  return {
    name: "component.resolve",
    description: "Resolve a component by name and service owner",
    permission: "component.read",
    inputSchema: keySchema,
    mode: "read",
    handler: async (raw, ctx) => {
      const { name, ownerId } = raw as { name: string; ownerId: string };
      const { snapshot } = await loadSnapshot<ComponentEntity>(rt, ctx, "component");
      const entity = snapshot.entities.get(await componentId(name, ownerId));
      return entity ? { entity } : null;
    },
  };
}
type CreateInput = { requestId: string; id?: string; data: Readonly<Record<string, unknown>> };

function componentOwner(snapshot: EntitySnapshot<ComponentEntity>, id: unknown): string {
  if (typeof id !== "string" || snapshot.nodes.get(id)?.entityType !== "service")
    throw new Error("Expected a service owner for c4.component");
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
    permission: "component.write",
    inputSchema: createSchema,
    mode: "write",
    handler: async (raw, ctx) => {
      const input = raw as CreateInput;
      const { scope, signal, snapshot } = await loadSnapshot<ComponentEntity>(rt, ctx, "component");
      const ownerId = componentOwner(snapshot, input.data["ownerId"]);
      const id = await componentId(input.data["name"] ?? input.data["title"], ownerId);
      const existing = componentExisting(snapshot, input, id, upsert);
      if (existing) return settle("committed", { entity: existing, unchanged: true });
      const { entity, relation } = await buildFacts(rt, input, id, ownerId, ctx.principal.id);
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
