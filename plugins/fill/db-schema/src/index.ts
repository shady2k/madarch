import type { FillProducer } from "@madarch/contract-fill";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import {
  buildSchemaBatch,
  type DbSchemaDatabaseFields,
  type DbSchemaKinds,
  type DbSchemaRelations,
  type DbSchemaTableFields,
} from "./builder.ts";
import { readSchemaRepo } from "./files.ts";

export const fillDbSchema: ServiceToken<FillProducer> = { name: "fill.producer.db-schema", version: "1.0.0" };

interface FillDbSchemaOptions {
  readonly kinds: DbSchemaKinds;
  readonly relations: DbSchemaRelations;
  readonly tableFields: DbSchemaTableFields;
  readonly databaseFields?: DbSchemaDatabaseFields;
}

export function createFillDbSchema(options: FillDbSchemaOptions): Plugin {
  const kinds = Object.freeze({ ...options.kinds });
  const relations = Object.freeze({ ...options.relations });
  const tableFields = Object.freeze({ ...options.tableFields });
  const databaseFields = Object.freeze({ ...(options.databaseFields ?? tableFields) });
  const producer: FillProducer = {
    id: "db-schema",
    name: "SQL & Drizzle Schema Extractor",
    locales: { en: { title: "SQL & Drizzle Schema Extractor" }, ru: { title: "Извлечение схем SQL и Drizzle" } },
    capabilities: Object.freeze(["snapshot"]),
    coverage: "full",
    produces: Object.freeze([kinds.database, kinds.table]),
    reads: Object.freeze([kinds.repository, kinds.file]),
    run(input, ctx) {
      ctx.signal.throwIfAborted();
      const repo = readSchemaRepo(ctx.snapshot, ctx.signal);
      const now = input.verifiedAt ?? ctx.now();
      return Promise.resolve(
        buildSchemaBatch(repo, kinds, relations, tableFields, input.validFrom ?? now, now, databaseFields),
      );
    },
  };
  Object.freeze(producer);
  return {
    manifest: { version: "0.1.0", id: "fill.db-schema", requires: [], provides: [fillDbSchema] },
    setup(ctx) {
      ctx.provide(fillDbSchema, producer);
    },
  };
}
