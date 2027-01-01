import { graph, type Scope } from "@madarch/contract-graph";
import type { OperationContext, OperationProvider } from "@madarch/contract-operations";
import { uiPlugin, type UiToken } from "@madarch/contract-ui";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import { locales, t } from "./messages.ts";
import { buildProvider } from "./ops.ts";
import { TASK_TYPE_RULE } from "./spec.ts";
export { TASK_TYPE_RULE };
export const implementsRelation = "implements" satisfies (typeof TASK_TYPE_RULE.relations.out)[number];
export const blocksRelation = "blocks" satisfies (typeof TASK_TYPE_RULE.relations.out)[number];
import type { EntityRuntime } from "./store.ts";
import type { IdPrefixOverrides } from "@madarch/entity-runtime";

export const entityTask: ServiceToken<OperationProvider> = { name: "entity.task", version: "1.0.0" };
export const taskUi: UiToken = { name: "entity.task.ui", version: "1.0.0" };
const moveEntry = new URL("./move-stage.tsx", import.meta.url).pathname;
const moveLocales = { en: { label: locales.en["move-stage-action"] }, ru: { label: locales.ru["move-stage-action"] } };

export function createTaskUi() {
  return uiPlugin(taskUi, [
    {
      slot: "component",
      version: "1.0.0",
      componentId: "entity.task.move-stage",
      framework: "react",
      entry: moveEntry,
    },
    {
      slot: "object-extension",
      version: "1.0.0",
      extensionId: "entity.task:move-stage",
      extension: {
        kind: "action",
        entityKind: TASK_TYPE_RULE.kind,
        label: t("move-stage-action"),
        locales: moveLocales,
        order: 10,
        requiresAll: ["task.move-stage", "graph.search"],
        node: { componentId: "entity.task.move-stage", instanceId: "task-move-stage" },
      },
    },
  ]);
}

interface EntityPluginOptions {
  readonly resolveScope: (context: OperationContext) => Scope;
  readonly maxPages?: number;
  readonly pageSize?: number;
  readonly now?: () => string;
  readonly idPrefixes?: IdPrefixOverrides;
}

export function createEntityTask(options: EntityPluginOptions): Plugin {
  const [maxPages, pageSize] = [options.maxPages ?? 200, options.pageSize ?? 200];
  if (!Number.isInteger(maxPages) || maxPages <= 0) throw new Error("Invalid maxPages");
  if (!Number.isInteger(pageSize) || pageSize <= 0) throw new Error("Invalid pageSize");
  const now = options.now ?? (() => new Date().toISOString());
  return {
    manifest: {
      version: "0.1.0",
      id: "system.entity.task",
      requires: [graph],
      provides: [{ ...entityTask, extensions: [{ slot: "entity", id: TASK_TYPE_RULE.kind }] }],
    },
    setup(ctx) {
      const backend = ctx.get(graph);
      if (!backend) throw new Error("Missing graph");
      const lifecycle = new AbortController();
      let stopped = false;
      ctx.effect(() => () => {
        stopped = true;
        lifecycle.abort(new Error("Entity task plugin stopped"));
      });
      const assertActive = () => {
        if (stopped) throw new Error("Entity task plugin stopped");
      };
      const rt: EntityRuntime = {
        backend,
        resolveScope: options.resolveScope,
        lifecycle: lifecycle.signal,
        assertActive,
        maxPages,
        pageSize,
        now,
        ...(options.idPrefixes ? { idPrefixes: options.idPrefixes } : {}),
      };
      ctx.provide(entityTask, buildProvider(rt));
    },
  };
}
