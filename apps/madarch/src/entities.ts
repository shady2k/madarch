import type { GraphRow } from "@madarch/contract-graph";
import {
  declaredEntitySchema,
  assertEntityModel,
  groundingSchema,
  type RegisteredEntityDefinition as EntityDefinition,
  describeDependencies,
  describeRelationIndex,
  type LoadedDomainPack,
  resolveGroundingPolicy,
} from "@madarch/entity-runtime";
import { createEntityAdr, entityAdr } from "@madarch/plugin-adr";
import { createEntityIdea, entityIdea } from "@madarch/plugin-idea";
import { createEntityResearch, entityResearch } from "@madarch/plugin-research";
import { createEntityOpenQuestion, entityOpenQuestion } from "@madarch/plugin-open-question";
import { createEntityRule, entityRule } from "@madarch/plugin-rule";
import { createEntityRuleCheck, entityRuleCheck } from "@madarch/plugin-rule-check";
import { createEntityComponent, entityComponent } from "@madarch/plugin-component";
import { TRACKER_PRESET, createTracker, tracker } from "@madarch/plugin-tracker";
import { createEntityDiagram, entityDiagram } from "@madarch/plugin-diagram";
import { createEntityMilestone, entityMilestone } from "@madarch/plugin-milestone";
import {
  PRODUCT_MANAGEMENT_PRESET,
  createProductManagement,
  productManagement,
} from "@madarch/plugin-product-management";
import { createEntityQuote, entityQuote } from "@madarch/plugin-quote";
import { createEntityRequirement, entityRequirement } from "@madarch/plugin-requirement";
import { createEntityDeployment, entityDeployment } from "@madarch/plugin-deployment";
import { createEntityBlock, entityBlock } from "@madarch/plugin-block";
import { createEntityDocument, entityDocument } from "@madarch/plugin-document";
import { createEntityEnvironment, entityEnvironment } from "@madarch/plugin-environment";
import { createEntityGlossaryTerm, entityGlossaryTerm } from "@madarch/plugin-glossary-term";
import { createEntityHost, entityHost } from "@madarch/plugin-host";
import { createEntityAccount, entityAccount } from "@madarch/plugin-account";
import { createEntityPerson, entityPerson } from "@madarch/plugin-person";
import { createEntityStatement, entityStatement } from "@madarch/plugin-statement";
import { blocksRelation, createEntityTask, entityTask } from "@madarch/plugin-task";
import { createEntityUserJourney, entityUserJourney } from "@madarch/plugin-user-journey";
import { createEntityUseCase, entityUseCase } from "@madarch/plugin-use-case";
import { createEntityBoundedContext, entityBoundedContext } from "@madarch/plugin-bounded-context";
import { createEntityContract, entityContract } from "@madarch/plugin-contract";
import { createEntityCrosscuttingConcept, entityCrosscuttingConcept } from "@madarch/plugin-crosscutting-concept";
import { createEntityDomain, entityDomain } from "@madarch/plugin-domain";
import { createEntityApiOperation, entityApiOperation } from "@madarch/plugin-api-operation";
import { createEntitySoftwareSystem, entitySoftwareSystem } from "@madarch/plugin-software-system";
import { createEntityStateMachine, entityStateMachine } from "@madarch/plugin-state-machine";
import { createEntityState, entityState } from "@madarch/plugin-state";
import { createEntityTransition, entityTransition } from "@madarch/plugin-transition";
import { createEntityStateEvent, entityStateEvent } from "@madarch/plugin-state-event";
import { createEntityRuntimeScenario, entityRuntimeScenario } from "@madarch/plugin-runtime-scenario";
import { createEntityScenarioStep, entityScenarioStep } from "@madarch/plugin-scenario-step";
import { createEntityExternalSystem, entityExternalSystem } from "@madarch/plugin-external-system";
import { createEntityTechnology, entityTechnology } from "@madarch/plugin-technology";
import { createEntityAcceptanceCriterion, entityAcceptanceCriterion } from "@madarch/plugin-acceptance-criterion";
import { createEntityCommit, entityCommit } from "@madarch/plugin-commit";
import { createEntityTestCase, entityTestCase } from "@madarch/plugin-test-case";
import { createEntityTestResult, entityTestResult } from "@madarch/plugin-test-result";
import { createEntityDefect, entityDefect } from "@madarch/plugin-defect";
import { createEntityRelease, entityRelease } from "@madarch/plugin-release";
import { createEntityCiWorkflow, entityCiWorkflow } from "@madarch/plugin-ci-workflow";
import { createEntityCiJob, entityCiJob } from "@madarch/plugin-ci-job";
import { createEntityIncident, entityIncident } from "@madarch/plugin-incident";
import { createEntityKnownIssue, entityKnownIssue } from "@madarch/plugin-known-issue";
import { createEntityProduct, entityProduct } from "@madarch/plugin-product";
import { createEntityGoal, entityGoal } from "@madarch/plugin-goal";
import { createEntityPersona, entityPersona } from "@madarch/plugin-persona";
import { createEntityFeature, entityFeature } from "@madarch/plugin-feature";
import { createEntityOrganization, entityOrganization } from "@madarch/plugin-organization";
import { createEntityTeam, entityTeam } from "@madarch/plugin-team";
import { createEntityRole, entityRole } from "@madarch/plugin-role";
import { createEntityNote, entityNote } from "@madarch/plugin-note";
import { createEntityScreen, entityScreen } from "@madarch/plugin-screen";
import { createEntityDesignFrame, entityDesignFrame } from "@madarch/plugin-design-frame";
import { createEntityUiComponent, entityUiComponent } from "@madarch/plugin-ui-component";
import { createEntityPullRequest, entityPullRequest } from "@madarch/plugin-pull-request";
import { createEntityReviewFinding, entityReviewFinding } from "@madarch/plugin-review-finding";
import { createEntityUserStory, entityUserStory } from "@madarch/plugin-user-story";
import { createEntityHypothesis, entityHypothesis } from "@madarch/plugin-hypothesis";
import { createEntityRisk, entityRisk } from "@madarch/plugin-risk";
import { createEntityTechnicalDebt, entityTechnicalDebt } from "@madarch/plugin-technical-debt";
import { createEntityPractice, entityPractice } from "@madarch/plugin-practice";
import { createEntitySkill, entitySkill } from "@madarch/plugin-skill";
import { createEntityHandoff, entityHandoff } from "@madarch/plugin-handoff";
import { codeEntities } from "./code-entities.ts";

const ENTITY_REGISTRY = {
  quote: { token: entityQuote, create: createEntityQuote },
  statement: { token: entityStatement, create: createEntityStatement },
  task: { token: entityTask, create: createEntityTask },
  requirement: { token: entityRequirement, create: createEntityRequirement },
  "user-journey": { token: entityUserJourney, create: createEntityUserJourney },
  "use-case": { token: entityUseCase, create: createEntityUseCase },
  milestone: { token: entityMilestone, create: createEntityMilestone },
  idea: { token: entityIdea, create: createEntityIdea },
  research: { token: entityResearch, create: createEntityResearch },
  adr: { token: entityAdr, create: createEntityAdr },
  "open-question": { token: entityOpenQuestion, create: createEntityOpenQuestion },
  rule: { token: entityRule, create: createEntityRule },
  "rule-check": { token: entityRuleCheck, create: createEntityRuleCheck },
  diagram: { token: entityDiagram, create: createEntityDiagram },
  component: { token: entityComponent, create: createEntityComponent },
  "glossary-term": { token: entityGlossaryTerm, create: createEntityGlossaryTerm },
  account: { token: entityAccount, create: createEntityAccount },
  person: { token: entityPerson, create: createEntityPerson },
  block: { token: entityBlock, create: createEntityBlock },
  document: { token: entityDocument, create: createEntityDocument },
  environment: { token: entityEnvironment, create: createEntityEnvironment },
  deployment: { token: entityDeployment, create: createEntityDeployment },
  host: { token: entityHost, create: createEntityHost },
  "software-system": { token: entitySoftwareSystem, create: createEntitySoftwareSystem },
  "crosscutting-concept": { token: entityCrosscuttingConcept, create: createEntityCrosscuttingConcept },
  domain: { token: entityDomain, create: createEntityDomain },
  "bounded-context": { token: entityBoundedContext, create: createEntityBoundedContext },
  contract: { token: entityContract, create: createEntityContract },
  "api-operation": { token: entityApiOperation, create: createEntityApiOperation },
  "state-machine": { token: entityStateMachine, create: createEntityStateMachine },
  state: { token: entityState, create: createEntityState },
  transition: { token: entityTransition, create: createEntityTransition },
  "state-event": { token: entityStateEvent, create: createEntityStateEvent },
  "runtime-scenario": { token: entityRuntimeScenario, create: createEntityRuntimeScenario },
  "scenario-step": { token: entityScenarioStep, create: createEntityScenarioStep },
  "external-system": { token: entityExternalSystem, create: createEntityExternalSystem },
  technology: { token: entityTechnology, create: createEntityTechnology },
  "acceptance-criterion": { token: entityAcceptanceCriterion, create: createEntityAcceptanceCriterion },
  commit: { token: entityCommit, create: createEntityCommit },
  "test-case": { token: entityTestCase, create: createEntityTestCase },
  "test-result": { token: entityTestResult, create: createEntityTestResult },
  defect: { token: entityDefect, create: createEntityDefect },
  release: { token: entityRelease, create: createEntityRelease },
  "ci-workflow": { token: entityCiWorkflow, create: createEntityCiWorkflow },
  "ci-job": { token: entityCiJob, create: createEntityCiJob },
  incident: { token: entityIncident, create: createEntityIncident },
  "known-issue": { token: entityKnownIssue, create: createEntityKnownIssue },
  product: { token: entityProduct, create: createEntityProduct },
  goal: { token: entityGoal, create: createEntityGoal },
  persona: { token: entityPersona, create: createEntityPersona },
  feature: { token: entityFeature, create: createEntityFeature },
  organization: { token: entityOrganization, create: createEntityOrganization },
  team: { token: entityTeam, create: createEntityTeam },
  role: { token: entityRole, create: createEntityRole },
  note: { token: entityNote, create: createEntityNote },
  screen: { token: entityScreen, create: createEntityScreen },
  "design-frame": { token: entityDesignFrame, create: createEntityDesignFrame },
  "ui-component": { token: entityUiComponent, create: createEntityUiComponent },
  "pull-request": { token: entityPullRequest, create: createEntityPullRequest },
  "review-finding": { token: entityReviewFinding, create: createEntityReviewFinding },
  "user-story": { token: entityUserStory, create: createEntityUserStory },
  hypothesis: { token: entityHypothesis, create: createEntityHypothesis },
  risk: { token: entityRisk, create: createEntityRisk },
  "technical-debt": { token: entityTechnicalDebt, create: createEntityTechnicalDebt },
  practice: { token: entityPractice, create: createEntityPractice },
  skill: { token: entitySkill, create: createEntitySkill },
  handoff: { token: entityHandoff, create: createEntityHandoff },
} as const;

type WiringOptions = Parameters<typeof createEntityTask>[0];

const presetEntries = [
  {
    ...PRODUCT_MANAGEMENT_PRESET,
    provider: { token: productManagement, owner: PRODUCT_MANAGEMENT_PRESET.id, prefix: "template" },
    create: createProductManagement,
  },
  {
    ...TRACKER_PRESET,
    provider: { token: tracker, owner: TRACKER_PRESET.id, prefix: "tracker" },
    create: (opts: WiringOptions) =>
      createTracker({
        ...opts,
        relations: {
          milestone_product: "milestone-product",
          affects: "affects",
          blocks: blocksRelation,
          owns: "owns",
          executes: "executes",
        },
      }),
  },
] as const;

export const presets = new Map<string, (typeof presetEntries)[number]>(
  presetEntries.map((preset) => [preset.id, preset]),
);
export const presetViews = (id?: string) => (id ? presets.get(id)?.views : undefined);

const registrations = new Map([
  ...Object.entries(ENTITY_REGISTRY).map(([id, entry]) => [id, entry] as const),
  ...codeEntities.map(([id, token, create]) => [id, { token, create }] as const),
]);

export function compositionPermissions(enabled: ReadonlySet<string>) {
  return [
    ...[...registrations.keys()].flatMap((id) => (enabled.has(id) ? [`${id}.read`, `${id}.write`] : [])),
    ...presetEntries.flatMap(({ id, provider }) =>
      enabled.has(id) ? [`${provider.prefix}.read`, `${provider.prefix}.write`] : [],
    ),
  ];
}

export function wireEntityPlugins(opts: WiringOptions, selected?: ReadonlySet<string>) {
  const entries = [...registrations].filter(([id]) => !selected || selected.has(id));
  const recipes = presetEntries.filter(({ id }) => !selected || selected.has(id));
  const plugins = [...entries.map(([, { create }]) => create(opts)), ...recipes.map(({ create }) => create(opts))];
  const providers = [
    ...entries.map(([id, { token }]) => ({ token, owner: id, prefix: id })),
    ...recipes.map(({ provider }) => provider),
  ];
  return {
    plugins,
    providers,
    grants: Object.fromEntries(
      plugins.map(({ manifest }) => [
        manifest.id,
        { read: [...manifest.requires, ...(manifest.optional ?? [])], provide: manifest.provides },
      ]),
    ),
    opReads: providers.map(({ token }) => token),
  };
}

export function presetPluginIds(template?: string, seed?: string): readonly string[] {
  const id = template?.trim().toLowerCase() || seed?.trim().toLowerCase() || PRODUCT_MANAGEMENT_PRESET.id;
  const preset = presets.get(id) ?? presetEntries[0];
  return [preset.id, ...preset.pluginIds];
}

export function buildEntityWiring(
  resolveScope: WiringOptions["resolveScope"],
  templateEnv?: string,
  seedEnv?: string,
  now = () => new Date().toISOString(),
  idPrefixes?: WiringOptions["idPrefixes"],
) {
  return wireEntityPlugins(
    { resolveScope, pageSize: 200, now, ...(idPrefixes && { idPrefixes }) },
    new Set(presetPluginIds(templateEnv, seedEnv)),
  );
}

const builtinEntries = [...registrations].map(([id, entry]) => {
  const definition = declaredEntitySchema(entry.token);
  if (definition?.prefix !== id) throw new Error(`Missing entity definition for ${id}`);
  return { definition, provider: { token: entry.token, owner: id, prefix: id } };
});

export function compileEntityModel(packs: readonly LoadedDomainPack[] = []) {
  const entries = [
    ...builtinEntries,
    ...packs.flatMap(({ id, providers }) =>
      providers.map((provider) => {
        const definition = declaredEntitySchema(provider.token);
        if (definition?.prefix !== provider.prefix)
          throw new Error(`Missing entity definition for ${id}/${provider.prefix}`);
        return { definition, provider };
      }),
    ),
  ];
  const definitions: readonly EntityDefinition[] = entries.map(({ definition }) => definition);
  const byPrefix = new Map<string, EntityDefinition>();
  for (const definition of definitions) {
    if (byPrefix.has(definition.prefix)) throw new Error(`Duplicate entity definition: ${definition.prefix}`);
    byPrefix.set(definition.prefix, definition);
  }
  assertEntityModel(definitions);
  return {
    validateSelection: (enabled: ReadonlySet<string>) => {
      assertEntityModel(definitions.filter(({ prefix }) => enabled.has(prefix)));
    },
    definitions,
    providers: entries.map(({ provider }) => provider),
    prefixes: [...byPrefix.keys()],
    ...compileGraphPolicy(definitions, byPrefix),
  };
}

function relationSources(schemas: readonly EntityDefinition[]) {
  const exact = new Map<string, Set<string>>();
  const legacy = new Map<string, Set<string>>();
  const add = (index: Map<string, Set<string>>, relation: string, prefix: string) => {
    const sources = index.get(relation) ?? new Set<string>();
    sources.add(prefix);
    index.set(relation, sources);
  };
  for (const { prefix, relations } of schemas) {
    const declared = new Set(relations.exact?.map(({ relation }) => relation));
    for (const relation of declared) add(exact, relation, prefix);
    for (const relation of relations.out) if (!declared.has(relation)) add(legacy, relation, prefix);
  }
  return { exact, legacy };
}

function filteredRelationIndex(active: readonly EntityDefinition[]) {
  const known = new Set(active.map(({ prefix }) => prefix));
  const index = describeRelationIndex(active);
  for (const source of [index.outgoing, index.inverse]) {
    for (const [kind, edges] of source) {
      if (known.has(kind))
        source.set(
          kind,
          edges.filter(({ from, to }) => known.has(from) && known.has(to)),
        );
      else source.delete(kind);
    }
  }
  return index;
}

function relationIndexFor(schemas: readonly EntityDefinition[]) {
  let lastActive: readonly EntityDefinition[] = [];
  let lastIndex = filteredRelationIndex(lastActive);
  return (enabled: (id: string) => boolean) => {
    const active = schemas.filter(({ prefix }) => enabled(prefix));
    if (active.length !== lastActive.length || active.some((schema, i) => schema !== lastActive[i])) {
      lastActive = active;
      lastIndex = filteredRelationIndex(active);
    }
    return lastIndex;
  };
}

function generatedLinkPolicy(schema: EntityDefinition | undefined) {
  return {
    registeredKind: schema?.kind,
    structuralGrounding: schema?.structuralGrounding === true,
    generatedOwner: schema?.keyEdge,
    generatedRequired: schema?.relations.required,
  };
}

function referencePolicyFor(byPrefix: ReadonlyMap<string, EntityDefinition>) {
  const registeredTarget = (kind: string) => byPrefix.has(kind);
  return (node: GraphRow) => {
    const type = node["entityType"];
    const schema = typeof type === "string" ? byPrefix.get(type) : undefined;
    const grounding = resolveGroundingPolicy(schema && groundingSchema(schema), node);
    return {
      systemConfig: schema?.systemConfig === true,
      requirementCoverage: Boolean(schema?.kind.startsWith("code.")),
      ...grounding,
      ...generatedLinkPolicy(schema),
      registeredTarget,
      requiredRelations: [...grounding.requiredRelations, ...referenceParents(schema, node, grounding.published)],
    };
  };
}

function referenceParents(schema: EntityDefinition | undefined, node: GraphRow, published: boolean) {
  if (!schema || isLegacyFields(schema.fields)) return [];
  return (schema.grounding ? published : node["status"] === "active") ? activeParents(schema) : [];
}

function compileGraphPolicy(schemas: readonly EntityDefinition[], byPrefix: ReadonlyMap<string, EntityDefinition>) {
  const { exact, legacy } = relationSources(schemas);
  const acyclic = new Set(schemas.flatMap(({ relations }) => relations.acyclic ?? []));
  const workspaceRelationIndex = relationIndexFor(schemas);
  const isRemoved = (from: string, type: string) => {
    const rules = byPrefix.get(from)?.relations;
    return rules?.exact !== undefined && !rules.out.includes(type);
  };
  function allowsIndexed(type: string, from: string, to: string, enabled: (id: string) => boolean) {
    const outgoing = workspaceRelationIndex(enabled).outgoing.get(from) ?? [];
    if (outgoing.some((edge) => edge.labels && edge.relation === type && edge.to === to)) return true;
    return enabled(from) && enabled(to) && !exact.get(type)?.has(from) && legacy.get(type)?.has(from) === true;
  }
  return {
    entityAcyclicGroup: (type: string) => (acyclic.has(type) ? type : undefined),
    workspaceRelationIndex,
    allowsWorkspaceEntityRelation: (
      type: string | undefined,
      from: string | undefined,
      to: string | undefined,
      enabled: (id: string) => boolean,
    ) => {
      if (type === undefined) return true;
      if (from !== undefined && isRemoved(from, type)) return false;
      if (!exact.has(type)) return true;
      return from !== undefined && to !== undefined && allowsIndexed(type, from, to, enabled);
    },
    entityReferencePolicy: referencePolicyFor(byPrefix),
  };
}

const isLegacyFields = (fields: EntityDefinition["fields"]): fields is readonly string[] => Array.isArray(fields);
const builtinModel = compileEntityModel();
export const indexedSchemas: Parameters<typeof describeRelationIndex>[0] = builtinModel.definitions;
export const { entityAcyclicGroup, workspaceRelationIndex, allowsWorkspaceEntityRelation, entityReferencePolicy } =
  builtinModel;

export function allowsEntityRelation(
  type: string | undefined,
  from: string | undefined,
  to: string | undefined,
): boolean {
  return allowsWorkspaceEntityRelation(type, from, to, () => true);
}

function activeParents(schema: EntityDefinition) {
  return describeDependencies(schema)
    .dependencies.filter((d) => !d.requiredForFillOnly)
    .map((d) => ({
      relation: d.relationType,
      targets: d.targets,
      count: 1,
      parent: true,
      incoming: schema.keyEdge?.relationType === d.relationType && schema.keyEdge.side === "to",
    }));
}
