import { graph, type Scope } from "@madarch/contract-graph";
import type { OperationContext, OperationSchema, OperationSpec } from "@madarch/contract-operations";
import type { Plugin } from "@madarch/plugin-api";
import { DEV_WORKSPACE_PRESET, devWorkspace } from "./preset.ts";
import { seedOp, type PresetRuntime } from "./seed-op.ts";
import { buildSeedDataset, type SeedDataset } from "./seed.ts";

export { DEV_WORKSPACE_PRESET, buildSeedDataset, devWorkspace };
export type { SeedDataset };
export type { WorkspaceEdge, WorkspaceEntity } from "./seed-data.ts";

interface DevWorkspaceOptions {
  readonly resolveScope: (context: OperationContext) => Scope;
  readonly maxPages?: number;
  readonly pageSize?: number;
  readonly now?: () => string;
}

const emptySchema: OperationSchema = {
  parse(input: unknown) {
    if (input === undefined) return {};
    if (typeof input !== "object" || input === null || Array.isArray(input) || Object.keys(input).length > 0) {
      throw new Error("input must be an empty object");
    }
    return {};
  },
};

function presetOp(): OperationSpec {
  return {
    name: "dev.preset",
    description: "Return the dev-workspace preset config for enabling the four entity plugins together",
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
  const now = options.now ?? (() => new Date().toISOString());
  return {
    manifest: { id: "dev-workspace", requires: [graph.name], provides: [devWorkspace.name] },
    setup(ctx) {
      const backend = ctx.get(graph);
      if (!backend) throw new Error("Missing graph.v1");
      const lifecycle = new AbortController();
      let stopped = false;
      ctx.effect(() => () => {
        stopped = true;
        lifecycle.abort(new Error("Dev workspace preset stopped"));
      });
      const rt: PresetRuntime = {
        backend,
        resolveScope: options.resolveScope,
        lifecycle: lifecycle.signal,
        assertActive: () => {
          if (stopped) throw new Error("Dev workspace preset stopped");
        },
        maxPages,
        pageSize,
        now,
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
