import { t } from "./messages.ts";
import { graph, type Scope } from "@madarch/contract-graph";
import type { OperationContext, OperationSpec } from "@madarch/contract-operations";
import type { Plugin } from "@madarch/plugin-api";
import { emptySchema } from "./tracker.operation-schemas.ts";
import { TRACKER_PRESET, tracker } from "./preset.ts";
import { seedOp, type PresetRuntime } from "./seed-op.ts";
import type { SeedRelations } from "./seed-data.ts";

export { TRACKER_PRESET, tracker };

interface TrackerOptions {
  readonly resolveScope: (context: OperationContext) => Scope;
  readonly relations: SeedRelations;
  readonly maxPages?: number;
  readonly pageSize?: number;
}

function presetOp(): OperationSpec {
  return {
    name: "tracker.preset",
    description: t("return-the-tracker-preset-config"),
    locales: { en: { title: "Read tracker preset" }, ru: { title: "Чтение шаблона трекера" } },
    permission: "tracker.read",
    inputSchema: emptySchema,
    mode: "read",
    handler: () => Promise.resolve(TRACKER_PRESET),
  };
}

export function createTracker(options: TrackerOptions): Plugin {
  const maxPages = options.maxPages ?? 200;
  const pageSize = options.pageSize ?? 200;
  if (!Number.isInteger(maxPages) || maxPages <= 0) throw new Error("Invalid maxPages");
  if (!Number.isInteger(pageSize) || pageSize <= 0) throw new Error("Invalid pageSize");
  return {
    manifest: { version: "0.1.0", id: "tracker", requires: [graph], provides: [tracker] },
    setup(ctx) {
      const backend = ctx.get(graph);
      if (!backend) throw new Error("Missing graph");
      const lifecycle = new AbortController();
      ctx.effect(() => () => {
        lifecycle.abort(new Error("Tracker preset stopped"));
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
        tracker,
        Object.freeze({
          owner: "tracker",
          prefix: "tracker",
          operations: Object.freeze([Object.freeze(presetOp()), Object.freeze(seedOp(rt))]),
        }),
      );
    },
  };
}
