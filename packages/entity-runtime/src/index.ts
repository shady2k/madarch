import { entityLabelKeys, missingEntityLabels } from "@madarch/contract-i18n";
import { relationTypes } from "./relation-inputs.ts";
import { graph, type Scope } from "@madarch/contract-graph";
import type {
  EntityWriteAction,
  OperationContext,
  OperationProvider,
  OperationSpec,
} from "@madarch/contract-operations";
import type { ExtensionDeclaration, Plugin, PluginContext, ServiceToken } from "@madarch/plugin-api";
import { operationsFor, type EntityOperationSpec, type EntityQuery } from "./operations.ts";
export { describeRelationEndpoints, readView, type EntityOperationSpec, type ReadViewSpec } from "./operations.ts";
import type { IdPrefixOverrides } from "./id-prefix.ts";
import { validateSchema, type EntitySchema } from "./schema.ts";
export { readCollectionRows, rowSetHints } from "./list-rows.ts";
export { entityId, keyRelation } from "./identity.ts";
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
const readProp = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
export function entityExtensions(value: unknown): readonly ExtensionDeclaration[] {
  const raw = readProp(value, "operations");
  if (!Array.isArray(raw)) throw new Error("Invalid entity provider: missing operations");
  const kinds = new Set<string>();
  for (const op of raw as readonly unknown[]) {
    const kind = readProp(op, "entityKind");
    if (typeof kind === "string" && kind.trim()) kinds.add(kind.trim());
  }
  return Object.freeze([...kinds].sort().map((id) => Object.freeze({ slot: "entity", id })));
}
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

function entityOperation<T extends { name: string }>(
  op: T,
  prefix: string,
  queries: Readonly<Record<string, EntityQuery>>,
  actions: readonly EntityWriteAction[],
) {
  const name = op.name.slice(prefix.length + 1);
  const action = actions.find((candidate) => candidate === name);
  return Object.freeze({
    ...op,
    ...(action && { universalWrite: action }),
    ...(!Object.hasOwn(queries, name) && { internalToWorkspace: true as const }),
  });
}

const declaredSchemas = new WeakMap<object, EntitySchema>();
export const declaredEntitySchema = (token: object) => declaredSchemas.get(token);

type EntityDefinition = EntitySchema & {
  readonly deletable?: true;
  readonly batching?: false;
  readonly universalWrites?: readonly EntityWriteAction[];
};
const defaultUniversalWrites = ["create", "update", "relation.link", "relation.unlink", "confirm"] as const;
type ExtendOperations = (ctx: PluginContext, operations: readonly EntityOperationSpec[]) => readonly OperationSpec[];
export function defineEntity(schema: EntityDefinition, queries: Readonly<Record<string, EntityQuery>> = {}) {
  const { deletable, batching, universalWrites = defaultUniversalWrites, ...def } = structuredClone(schema);
  const { prefix } = validateSchema(def);
  validateLabels(def);
  const extensions = Object.freeze([Object.freeze({ slot: "entity", id: def.kind })]);
  const token: ServiceToken<OperationProvider> = {
    name: `entity.${prefix}`,
    version: "1.0.0",
  };
  declaredSchemas.set(token, def);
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
      const operations = Object.freeze(
        operationsFor(rt, def, queries, deletable, batching).map((op) =>
          entityOperation(op, prefix, queries, universalWrites),
        ),
      );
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

export { readRelatedIds, relationScopeInput, verifyParentAccess } from "./relation-scope.ts";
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
  DOMAIN_PACK_FORMAT,
  loadDomainPackWith,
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
  DOMAIN_PACK_FORMAT,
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
