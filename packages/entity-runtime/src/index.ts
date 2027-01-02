import { entityLabelKeys, missingEntityLabels } from "@madarch/contract-i18n";
import { relationTypes } from "./relation-inputs.ts";
import { graph, type Scope } from "@madarch/contract-graph";
import type {
  EntityWriteAction,
  OperationContext,
  OperationProvider,
  OperationSpec,
} from "@madarch/contract-operations";
import type { ExtensionInspector, Plugin, PluginContext, ServiceToken } from "@madarch/plugin-api";
import { z } from "zod";
import { operationsFor, type EntityOperationSpec, type EntityQuery } from "./operations.ts";
export { describeRelationEndpoints, readView, type EntityOperationSpec, type ReadViewSpec } from "./operations.ts";
import type { IdPrefixOverrides } from "./id-prefix.ts";
import { validateSchema, type EntitySchema } from "./schema.ts";
export {
  decodeSourcePage,
  nonEmpty as readRowSetText,
  normalizeRowsInput,
  readStoredFilter,
  readStoredSort,
  readStoredView,
  rowSetFields,
  rowSetRequest,
  type RowSetInput,
} from "./row-set.ts";
export { readCollectionRows, rowSetHints } from "./list-rows.ts";
export { entityId, keyRelation } from "./identity.ts";
export { assertHumanTitle, isHumanTitleValidated, isTechnicalSlugTitle } from "./title.ts";
export {
  readNodePage,
  readOrderedList,
  readSnapshot,
  safeApply,
  type Edge,
  type Node,
  type Snapshot,
} from "./graph.ts";
export { countActiveRelations, createRelationOps, filterRelations } from "./relation-ops.ts";
export { enrichEdgeLabel } from "./relations.ts";
interface Options {
  readonly resolveScope: (c: OperationContext) => Scope;
  readonly now?: () => string;
  readonly idPrefixes?: IdPrefixOverrides;
}
const providerMetadata = z.object({
  operations: z.array(z.object({ entityKind: z.string().trim().optional().catch(undefined) }).catch({})),
});
export const entityExtensions: ExtensionInspector = (value) => {
  const parsed = providerMetadata.safeParse(value);
  if (!parsed.success) throw new Error("Invalid entity provider: missing operations");
  const kinds = new Set<string>();
  for (const { entityKind } of parsed.data.operations) if (entityKind) kinds.add(entityKind);
  return Object.freeze([...kinds].sort().map((id) => Object.freeze({ slot: "entity", id })));
};
function validateLabels(def: EntitySchema): void {
  const keys = entityLabelKeys(
    Object.keys(def.fields),
    Object.values(def.fields).flatMap((field) => field.values ?? []),
    relationTypes(def),
  );
  const missing = missingEntityLabels(keys, def.locales);
  if (missing.length) {
    throw new Error(
      `system.entity.${def.prefix}: missing labels ${missing.map(({ language, key }) => `${language}/${key}`).join(", ")}`,
    );
  }
}

// Store-backed entities keep their existing field-name list and lifecycle shape.
export type RegisteredEntityDefinition = Pick<
  EntitySchema,
  "prefix" | "kind" | "relations" | "keyEdge" | "sources" | "grounding" | "structuralGrounding" | "systemConfig"
> & {
  readonly dag?: EntitySchema["dag"] | { readonly root: boolean };
  readonly fields: EntitySchema["fields"] | readonly string[];
  readonly statuses?: readonly string[];
};
const declaredSchemas = new WeakMap<ServiceToken<OperationProvider>, RegisteredEntityDefinition>();
export const declaredEntitySchema = (token: ServiceToken<OperationProvider>) => declaredSchemas.get(token);

export function declareEntityToken(definition: RegisteredEntityDefinition): ServiceToken<OperationProvider> {
  const token = Object.freeze({ name: `entity.${definition.prefix}`, version: "1.0.0" });
  declaredSchemas.set(token, definition);
  return token;
}

type EntityDefinition = EntitySchema & {
  readonly deletable?: true;
  readonly batching?: false;
  readonly universalWrites?: readonly EntityWriteAction[];
};
type ExtendOperations = (ctx: PluginContext, operations: readonly EntityOperationSpec[]) => readonly OperationSpec[];
export function defineEntity(schema: EntityDefinition, queries: Readonly<Record<string, EntityQuery>> = {}) {
  const { deletable, batching, universalWrites, ...def } = structuredClone(schema);
  const { prefix } = validateSchema(def);
  validateLabels(def);
  const extensions = Object.freeze([Object.freeze({ slot: "entity", id: def.kind })]);
  const token = declareEntityToken(def);
  const create = (o: Options, extendOperations?: ExtendOperations): Plugin => ({
    manifest: {
      version: "0.1.0",
      id: `system.entity.${prefix}`,
      requires: [graph],
      provides: [{ name: token.name, version: token.version, extensions }],
    },
    setup(ctx) {
      const backend = ctx.get(graph);
      if (!backend) throw new Error("Missing graph");
      const life = new AbortController();
      ctx.effect(() => life.abort.bind(life));
      const rt = {
        graph: backend,
        scope: o.resolveScope,
        signal: life.signal,
        now: o.now ?? (() => new Date().toISOString()),
        ...(o.idPrefixes ? { idPrefixes: o.idPrefixes } : {}),
      };
      const operations = Object.freeze(operationsFor(rt, def, queries, deletable, batching, universalWrites));
      const finalOperations = extendOperations ? Object.freeze(extendOperations(ctx, operations)) : operations;
      ctx.provide(token, Object.freeze({ owner: prefix, prefix, operations: finalOperations }));
    },
  });
  return { token, kind: def.kind, create };
}

export {
  choices,
  closed,
  createInput,
  emptyInput,
  entityIdInput,
  entityProperties,
  evidenceInput,
  expectedVersion,
  idInput,
  nonBlank,
  pageInput,
  provenanceInput,
  searchInput,
  text,
  unpackCreate,
  updateInput,
  withPage,
} from "./input-schema.ts";
export { entityInputs } from "./entity-inputs.ts";
export { relationInputs } from "./relation-inputs.ts";
export {
  assertIdPrefix,
  effectiveIdPrefix,
  nextIdentifier,
  withIdentifierLock,
  type IdPrefixOverrides,
} from "./id-prefix.ts";

export { readRelatedIds, relationScopeInput, verifyEntityRead, verifyParentAccess } from "./relation-scope.ts";
export { buildNodeListQuery, closedListSchema, listFilterDefinitions, listQueryProps } from "./list-query.ts";

export {
  catalogSources,
  describeCatalogSources,
  internalEntityCatalogSource,
  type CatalogSource,
  type CatalogSourceId,
} from "./catalog-sources.ts";
import {
  compileDomainPack,
  decodeDomainPackSpec,
  DOMAIN_PACK_FORMAT,
  loadDomainPackWith,
  parseDomainPackArtifactJson,
  parseDomainPackYaml,
  verifyDomainPackArtifact,
  type CompiledDomainPackArtifact,
  type DomainPackEntityDef,
  type DomainPackRuntimeOptions,
  type DomainPackSpec,
  type LoadedDomainPack,
} from "./domain-pack.ts";
export {
  compileDomainPack,
  decodeDomainPackSpec,
  DOMAIN_PACK_FORMAT,
  parseDomainPackArtifactJson,
  parseDomainPackYaml,
  verifyDomainPackArtifact,
  type CompiledDomainPackArtifact,
  type DomainPackEntityDef,
  type DomainPackRuntimeOptions,
  type DomainPackSpec,
  type LoadedDomainPack,
};
export function loadDomainPack(artifact: CompiledDomainPackArtifact): LoadedDomainPack {
  return loadDomainPackWith(artifact, defineEntity);
}

export { describeDependencies, describeRelationIndex, describeSchemaRelations } from "./schema.ts";
export {
  isEntityPublished,
  resolveGroundingPolicy,
  type GroundableBlockKind,
  type GroundableBlockRule,
  type GroundedRelationRule,
  type GroundingPolicy,
  type PublicationPolicy,
} from "./grounding.ts";

export type { ExactRelation } from "./entity-relations.ts";

export { fragmentReferenceEntry, type FragmentReferenceEntry } from "./fragment-references.ts";

export { entityModelViolations, assertEntityModel, groundingSchema } from "./entity-model.ts";
