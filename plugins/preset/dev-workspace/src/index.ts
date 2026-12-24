import { t } from "./messages.ts";
import { graph, type Scope } from "@madarch/contract-graph";
import type { OperationContext, OperationSpec } from "@madarch/contract-operations";
import type { Plugin } from "@madarch/plugin-api";
import { emptySchema } from "./dev-workspace.operation-schemas.ts";
import { DEV_WORKSPACE_PRESET, devWorkspace } from "./preset.ts";
import { seedOp, type PresetRuntime } from "./seed-op.ts";
import type { SeedRelations } from "./seed-data.ts";

export { DEV_WORKSPACE_PRESET, devWorkspace };

interface DevWorkspaceOptions {
  readonly resolveScope: (context: OperationContext) => Scope;
  readonly relations: SeedRelations;
  readonly maxPages?: number;
  readonly pageSize?: number;
}

function presetOp(): OperationSpec {
  return {
    name: "dev.preset",
    description: t("return-the-dev-workspace-preset-config-for-enabling-the-four-entity-plugins-together"),
    locales: { en: { title: "Read dev preset" }, ru: { title: "Чтение учебного шаблона" } },
    permission: "dev.read",
    inputSchema: emptySchema,
    mode: "read",
    handler: () => Promise.resolve(DEV_WORKSPACE_PRESET),
  };
}

export function createDevWorkspace(options: DevWorkspaceOptions): Plugin {
  const maxPages = options.maxPages ?? 200;
  const pageSize = options.pageSize ?? 200;
  if (!Number.isInteger(maxPages) || maxPages <= 0) throw new Error("Invalid maxPages");
  if (!Number.isInteger(pageSize) || pageSize <= 0) throw new Error("Invalid pageSize");
  return {
    manifest: { version: "0.1.0", id: "dev-workspace", requires: [graph], provides: [devWorkspace] },
    setup(ctx) {
      const backend = ctx.get(graph);
      if (!backend) throw new Error("Missing graph");
      const lifecycle = new AbortController();
      ctx.effect(() => () => {
        lifecycle.abort(new Error("Dev workspace preset stopped"));
      });
      const rt: PresetRuntime = {
        backend,
        resolveScope: options.resolveScope,
        relations: Object.freeze({ ...options.relations }),
        lifecycle: lifecycle.signal,
        maxPages,
        pageSize,
      };
      ctx.provide(
        devWorkspace,
        Object.freeze({
          owner: "dev-workspace",
          prefix: "dev",
          operations: Object.freeze([Object.freeze(presetOp()), Object.freeze(seedOp(rt))]),
        }),
      );
    },
  };
}
