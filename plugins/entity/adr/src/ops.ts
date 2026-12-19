import type { OperationProvider, OperationSpec } from "@madarch/contract-operations";
import { filterRelations, relationOps } from "./relations.ts";
import { createSchema, emptySchema, idSchema, searchSchema, updateSchema } from "./schemas.ts";
import {
  ADR_TYPE_RULE,
  buildAdrSummary,
  createAdr,
  filterAdrs,
  listAdrsSchema,
  patchAdr,
  searchAdrs,
  type AdrEntity,
  type AdrListInput,
} from "./spec.ts";
import { loadSnapshot, safeApply, settle, type EntityRuntime } from "./store.ts";

function schemaOp(): OperationSpec {
  return {
    name: "adr.schema",
    description: "Return adr entity type descriptor, allowed fields, enums, and relation rules",
    permission: "adr.read",
    inputSchema: emptySchema,
    mode: "read",
    handler: () => Promise.resolve(ADR_TYPE_RULE),
  };
}

function getOp(rt: EntityRuntime): OperationSpec {
  return {
    name: "adr.get",
    description: "Get one adr entity with outgoing and incoming graph relations",
    permission: "adr.read",
    inputSchema: idSchema,
    mode: "read",
    handler: async (raw, ctx) => {
      const { id } = raw as { id: string };
      const { snapshot } = await loadSnapshot<AdrEntity>(rt, ctx, "adr");
      const entity = snapshot.entities.get(id);
      if (!entity) return null;
      return {
        entity,
        outgoing: filterRelations(snapshot, { entityId: id, direction: "out", includeInactive: false }),
        incoming: filterRelations(snapshot, { entityId: id, direction: "in", includeInactive: false }),
      };
    },
  };
}

function listOp(rt: EntityRuntime): OperationSpec {
  return {
    name: "adr.list",
    description: "List adrs filtered by type-specific fields or tag",
    permission: "adr.read",
    inputSchema: listAdrsSchema,
    mode: "read",
    collection: {
      space: "Entities",
      label: "ADRs",
      columns: ["title", "status", "date"],
      detail: {
        operation: "adr.get",
        idField: "id",
        inputField: "id",
        entityField: "entity",
        titleField: "title",
        outgoingField: "outgoing",
        incomingField: "incoming",
      },
      fields: { context: "markdown", decision: "markdown", consequences: "markdown" },
    },
    handler: async (raw, ctx) =>
      filterAdrs((await loadSnapshot<AdrEntity>(rt, ctx, "adr")).snapshot, raw as AdrListInput),
  };
}

function searchOp(rt: EntityRuntime): OperationSpec {
  return {
    name: "adr.search",
    description: "Search adrs by case-insensitive substring match",
    permission: "adr.read",
    inputSchema: searchSchema,
    mode: "read",
    handler: async (raw, ctx) => {
      const { query, limit } = raw as { query: string; limit: number };
      return searchAdrs((await loadSnapshot<AdrEntity>(rt, ctx, "adr")).snapshot, query, limit);
    },
  };
}

function summaryOp(rt: EntityRuntime): OperationSpec {
  return {
    name: "adr.summary",
    description: "Summarize ADRs counts and active relations touching them",
    permission: "adr.read",
    inputSchema: emptySchema,
    mode: "read",
    handler: async (_raw, ctx) => buildAdrSummary((await loadSnapshot<AdrEntity>(rt, ctx, "adr")).snapshot),
  };
}

function createOp(rt: EntityRuntime): OperationSpec {
  return {
    name: "adr.create",
    description: "Create a new adr entity in the current graph",
    permission: "adr.write",
    inputSchema: createSchema,
    mode: "write",
    handler: async (raw, ctx) => {
      const input = raw as { requestId: string; id?: string; data: Readonly<Record<string, unknown>> };
      const { scope, signal, snapshot } = await loadSnapshot<AdrEntity>(rt, ctx, "adr");
      const entity = createAdr(input.data, input.id, ctx.principal.id, rt.now());
      if (snapshot.nodeIds.has(entity.id)) throw new Error(`Entity already exists: ${entity.id}`);
      const res = await safeApply(rt.backend, scope, input.requestId, [{ kind: "node", value: entity }], signal);
      return settle(res.outcome, { entity });
    },
  };
}

function updateOp(rt: EntityRuntime): OperationSpec {
  return {
    name: "adr.update",
    description: "Update fields of an existing adr entity while preserving identity and history",
    permission: "adr.write",
    inputSchema: updateSchema,
    mode: "write",
    handler: async (raw, ctx) => {
      const input = raw as { requestId: string; id: string; patch: Readonly<Record<string, unknown>> };
      const { scope, signal, snapshot } = await loadSnapshot<AdrEntity>(rt, ctx, "adr");
      const existing = snapshot.entities.get(input.id);
      if (!existing) throw new Error(`Adr not found: ${input.id}`);
      const entity = patchAdr(existing, input.patch, ctx.principal.id, rt.now());
      const res = await safeApply(rt.backend, scope, input.requestId, [{ kind: "node", value: entity }], signal);
      return settle(res.outcome, { entity });
    },
  };
}

export function buildProvider(rt: EntityRuntime): OperationProvider {
  const ops = [
    schemaOp(),
    getOp(rt),
    listOp(rt),
    searchOp(rt),
    summaryOp(rt),
    createOp(rt),
    updateOp(rt),
    ...relationOps(rt, "adr", "adr", "adr.read", "adr.write"),
  ];
  return Object.freeze({
    owner: "adr",
    prefix: "adr",
    operations: Object.freeze(ops.map((spec) => Object.freeze(spec))),
  });
}
