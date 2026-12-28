import { entityInputs, relationInputs } from "@madarch/entity-runtime";
import { BUILTIN_DOMAIN_PACK_ARTIFACTS } from "./domain-packs.ts";

export const operationSchemas = [...BUILTIN_DOMAIN_PACK_ARTIFACTS.values()].flatMap((pack) =>
  pack.entities.flatMap((entry) => [
    ...Object.values(entityInputs(entry.schema)),
    ...Object.values(relationInputs(entry.schema)),
  ]),
);
