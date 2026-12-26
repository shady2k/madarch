import { withPage } from "@madarch/entity-runtime";
import { locales, t } from "./messages.ts";
import { createRelationOps, filterRelations } from "@madarch/entity-runtime";
import { componentId, createOp } from "./fill-ops.ts";
import { operationActor, type OperationContext, type OperationProvider, type OperationSpec } from "@madarch/contract-operations";
import {
  emptySchema,
  idSchema,
  keySchema,
  searchSchema,
  updateSchema,
  listComponentsSchema,
} from "./input.operation-schemas.ts";
import {
  COMPONENT_ID_PREFIX,
  COMPONENT_TYPE_RULE,
  buildComponentSummary,
  filterComponents,
  patchComponent,
  searchComponents,
  type ComponentEntity,
  type ComponentListInput,
} from "./spec.ts";
import {
  checkedScope,
  IMPLEMENTED_BY,
  loadByIds,
  loadSnapshot,
  safeApply,
  settle,
  type EntityRuntime,
} from "./store.ts";
const COMPONENT_OP_TITLES: Readonly<Record<string, readonly [string, string]>> = {
  schema: ["Component schema", "Схема компонента"],
  get: ["Read component", "Чтение компонента"],
  resolve: ["Resolve component", "Поиск компонента по ключу"],
  search: ["Search components", "Поиск компонентов"],
  summary: ["Component summary", "Сводка компонентов"],
};
function componentRead(
  name: string,
  description: string,
  inputSchema: OperationSpec["inputSchema"],
  handler: OperationSpec["handler"],
): OperationSpec {
  const [en, ru] = COMPONENT_OP_TITLES[name] ?? [name, name];
  return {
    name: `component.${name}`,
    description,
    locales: { en: { title: en }, ru: { title: ru } },
    inputSchema,
    handler,
    permission: "component.read",
    mode: "read",
  };
}
function schemaOp(): OperationSpec {
  return componentRead("schema", "Return the component entity type descriptor", emptySchema, () =>
    Promise.resolve(COMPONENT_TYPE_RULE),
  );
}
function resolveOp(rt: EntityRuntime): OperationSpec {
  return componentRead("resolve", "Resolve a component by name and service owner", keySchema, async (raw, ctx) => {
    const { name, ownerId } = raw as { name: string; ownerId: string };
    checkedScope(rt, ctx);
    const id = await componentId(name, ownerId);
    const { snapshot } = await loadByIds<ComponentEntity>(rt, ctx, "component", [`node:${id}`]);
    const entity = snapshot.entities.get(id);
    return entity ? { entity } : null;
  });
}
function getOp(rt: EntityRuntime): OperationSpec {
  return componentRead("get", "Get a component and its relations", idSchema, async (raw, ctx) => {
    const { id } = raw as { id: string };
    const entity = (await loadByIds<ComponentEntity>(rt, ctx, "component", [`node:${id}`])).snapshot.entities.get(id);
    if (!entity) return null;
    const { snapshot } = await loadSnapshot<ComponentEntity>(rt, ctx, "component", { edgeEndpointId: id });
    return {
      entity,
      outgoing: filterRelations(snapshot, { entityId: id, direction: "out", includeInactive: false }),
      incoming: filterRelations(snapshot, { entityId: id, direction: "in", includeInactive: false }),
    };
  });
}
function listOp(rt: EntityRuntime): OperationSpec {
  return {
    name: "component.list",
    description: "List components filtered by type-specific fields or tag",
    locales: { en: { title: "List components" }, ru: { title: "Список компонентов" } },
    permission: "component.read",
    inputSchema: listComponentsSchema,
    mode: "read",
    collection: {
      enumFields: ["status", "componentKind"],
      schemaOperation: "component.schema",
      titleField: "title",
      idPrefix: COMPONENT_ID_PREFIX,
      summaryField: "summary",
      locales,
      space: t("space"),
      label: t("label"),
      columns: ["title", "componentKind"],
      detail: {
        operation: "component.get",
        idField: "id",
        inputField: "id",
        entityField: "entity",
        titleField: "title",
        outgoingField: "outgoing",
        incomingField: "incoming",
      },
    },
    handler: async (raw, ctx) =>
      filterComponents(
        (await loadSnapshot<ComponentEntity>(rt, ctx, "component", true)).snapshot,
        withPage(raw as Partial<ComponentListInput>),
      ),
  };
}
function searchOp(rt: EntityRuntime): OperationSpec {
  return componentRead(
    "search",
    "Search components by case-insensitive substring match",
    searchSchema,
    async (raw, ctx) => {
      const { query, limit } = raw as { query: string; limit?: number };
      return searchComponents(
        (await loadSnapshot<ComponentEntity>(rt, ctx, "component", true)).snapshot,
        query,
        limit ?? 50,
      );
    },
  );
}
function summaryOp(rt: EntityRuntime): OperationSpec {
  return componentRead("summary", "Summarize component counts and active relations", emptySchema, async (_raw, ctx) =>
    buildComponentSummary((await loadSnapshot<ComponentEntity>(rt, ctx, "component")).snapshot),
  );
}
function updateOp(rt: EntityRuntime): OperationSpec {
  return {
    name: "component.update",
    description: "Update fields of an existing component entity while preserving identity and history",
    locales: { en: { title: "Update component" }, ru: { title: "Изменение компонента" } },
    permission: "component.write",
    inputSchema: updateSchema,
    mode: "write",
    handler: async (raw, ctx) => {
      const input = raw as {
        requestId: string;
        id: string;
        expectedVersion?: number;
        patch: Readonly<Record<string, unknown>>;
      };
      const { scope, signal, snapshot } = await loadByIds<ComponentEntity>(rt, ctx, "component", [`node:${input.id}`]);
      const existing = snapshot.entities.get(input.id);
      const { id, expectedVersion, patch, requestId } = input;
      const condition =
        expectedVersion === undefined ? undefined : { id, expectedVersion, observedVersion: existing?.version, patch };
      if (condition?.observedVersion !== expectedVersion)
        return safeApply(rt.backend, scope, requestId, [], signal, condition);
      if (!existing) throw new Error(`Component not found: ${id}`);
      const entity = patchComponent(existing, patch, operationActor(ctx), rt.now());
      const res = await safeApply(rt.backend, scope, requestId, [{ kind: "node", value: entity }], signal, condition);
      return condition ? res : settle(res.outcome, { entity });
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
    createOp(rt, true),
    resolveOp(rt),
    updateOp(rt),
    ...createRelationOps(
      {
        graph: rt.backend,
        scope: (c: OperationContext) => {
          rt.assertActive();
          return rt.resolveScope(c);
        },
        signal: rt.lifecycle,
        now: rt.now,
        maxPages: rt.maxPages,
        pageSize: rt.pageSize,
      },
      COMPONENT_TYPE_RULE,
      { edgeId: (r, f, t) => (r === IMPLEMENTED_BY ? undefined : `${r}:${f}:${t}`) },
    ),
  ];
  return Object.freeze({
    owner: "component",
    prefix: "component",
    operations: Object.freeze(ops.map((spec) => Object.freeze({ ...spec, entityKind: COMPONENT_TYPE_RULE.kind }))),
  });
}
