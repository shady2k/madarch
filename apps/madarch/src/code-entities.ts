import { graph } from "@madarch/contract-graph";
import { createEntityService, entityService } from "@madarch/plugin-service";
import { createEntityRepository, entityRepository } from "@madarch/plugin-repository";
import { createEntityDirectory, entityDirectory } from "@madarch/plugin-directory";
import { createEntityFile, entityFile } from "@madarch/plugin-file";
import { createEntityModule, entityModule } from "@madarch/plugin-module";
import { createEntitySymbol, entitySymbol } from "@madarch/plugin-symbol";
import { createEntityDatabase, entityDatabase } from "@madarch/plugin-database";
import { createEntityTable, entityTable } from "@madarch/plugin-table";
import { createEntityCollection, entityCollection } from "@madarch/plugin-entity-collection";
import { createEntityQuery, entityQuery } from "@madarch/plugin-entity-query";
import { createEntitySavedView, entitySavedView } from "@madarch/plugin-entity-saved-view";
type Options = Parameters<typeof createEntityFile>[0];

const codeEntities = [
  ["service", entityService, createEntityService],
  ["repository", entityRepository, createEntityRepository],
  ["directory", entityDirectory, createEntityDirectory],
  ["file", entityFile, createEntityFile],
  ["module", entityModule, createEntityModule],
  ["symbol", entitySymbol, createEntitySymbol],
  ["database", entityDatabase, createEntityDatabase],
  ["table", entityTable, createEntityTable],
  ["data-collection", entityCollection, createEntityCollection],
  ["data-query", entityQuery, createEntityQuery],
  ["saved-view", entitySavedView, createEntitySavedView],
] as const;

export const CODE_ENTITY_PERMISSIONS = Object.freeze(
  codeEntities.flatMap(([prefix]) => [`${prefix}.read`, `${prefix}.write`]),
);

export function buildCodeWiring(options: Options) {
  return {
    plugins: codeEntities.map(([, , create]) => create(options)),
    providers: codeEntities.map(([prefix, token]) => ({ prefix, token, owner: prefix })),
    grants: Object.fromEntries(
      codeEntities.map(([prefix, token]) => [`system.entity.${prefix}`, { read: [graph], provide: [token] }]),
    ),
  };
}
