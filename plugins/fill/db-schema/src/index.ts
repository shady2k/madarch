import type { FillProducer } from "@madarch/contract-fill";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import { buildSchemaBatch } from "./builder.ts";
import { readSchemaRepo } from "./files.ts";

export const fillDbSchema: ServiceToken<FillProducer> = { name: "fill.producer.db-schema.v1" };

export function createFillDbSchema(): Plugin {
  const producer: FillProducer = {
    id: "db-schema",
    name: "SQL & Drizzle Schema Extractor",
    mode: "deterministic",
    coverage: "full",
    produces: Object.freeze(["database", "table"]),
    run(input, ctx) {
      ctx.signal.throwIfAborted();
      const repo = readSchemaRepo(input.source, ctx.signal);
      const now = input.verifiedAt ?? ctx.now();
      return Promise.resolve(buildSchemaBatch(repo, input.validFrom ?? now, now));
    },
  };
  Object.freeze(producer);
  return {
    manifest: { id: "fill.db-schema", requires: [], provides: [fillDbSchema.name] },
    setup(ctx) {
      ctx.provide(fillDbSchema, producer);
    },
  };
}
