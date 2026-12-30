import {
  declaredEntitySchema,
  describeDependencies,
  describeRelationIndex,
  isEntityPublished,
  resolveGroundingPolicy,
} from "@madarch/entity-runtime";
import { ADR_TYPE_RULE, createEntityAdr, decidesRelation, entityAdr } from "@madarch/plugin-adr";
import { createEntityIdea, entityIdea } from "@madarch/plugin-idea";
import { createEntityResearch, entityResearch } from "@madarch/plugin-research";
import { createEntityOpenQuestion, entityOpenQuestion } from "@madarch/plugin-open-question";
import { createEntityRule, entityRule } from "@madarch/plugin-rule";
import { createEntityRuleCheck, entityRuleCheck } from "@madarch/plugin-rule-check";
import {
  COMPONENT_TYPE_RULE,
  createEntityComponent,
  dependsOnRelation,
  entityComponent,
} from "@madarch/plugin-component";
import { DEV_WORKSPACE_PRESET, createDevWorkspace, devWorkspace } from "@madarch/plugin-dev-workspace";
import { DIAGRAM_TYPE_RULE, createEntityDiagram, describesRelation, entityDiagram } from "@madarch/plugin-diagram";
import { createEntityMilestone, entityMilestone } from "@madarch/plugin-milestone";
import {
  PRODUCT_MANAGEMENT_PRESET,
  createProductManagement,
  productManagement,
} from "@madarch/plugin-product-management";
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
import { blocksRelation, createEntityTask, entityTask, implementsRelation, TASK_TYPE_RULE } from "@madarch/plugin-task";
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
  statement: { token: entityStatement, create: createEntityStatement },
  task: { token: entityTask, create: createEntityTask, rule: TASK_TYPE_RULE },
  requirement: { token: entityRequirement, create: createEntityRequirement },
  "user-journey": { token: entityUserJourney, create: createEntityUserJourney },
  "use-case": { token: entityUseCase, create: createEntityUseCase },
  milestone: { token: entityMilestone, create: createEntityMilestone },
  idea: { token: entityIdea, create: createEntityIdea },
  research: { token: entityResearch, create: createEntityResearch },
  adr: { token: entityAdr, create: createEntityAdr, rule: ADR_TYPE_RULE },
  "open-question": { token: entityOpenQuestion, create: createEntityOpenQuestion },
  rule: { token: entityRule, create: createEntityRule },
  "rule-check": { token: entityRuleCheck, create: createEntityRuleCheck },
  diagram: { token: entityDiagram, create: createEntityDiagram, rule: DIAGRAM_TYPE_RULE },
  component: { token: entityComponent, create: createEntityComponent, rule: COMPONENT_TYPE_RULE },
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
    ...DEV_WORKSPACE_PRESET,
    provider: { token: devWorkspace, owner: DEV_WORKSPACE_PRESET.id, prefix: "dev" },
    create: (opts: WiringOptions) =>
      createDevWorkspace({
        ...opts,
        relations: {
          implements: implementsRelation,
          blocks: blocksRelation,
          decides: decidesRelation,
          describes: describesRelation,
          depends_on: dependsOnRelation,
        },
      }),
  },
] as const;

export const presets = new Map<string, (typeof presetEntries)[number]>(
  presetEntries.map((preset) => [preset.id, preset]),
);
export const presetViews = (id?: string) => {
  const preset = id ? presets.get(id) : undefined;
  return preset?.views;
};

const registrations = new Map([
  ...Object.entries(ENTITY_REGISTRY).map(([id, entry]) => [id, entry] as const),
  ...codeEntities.map(([id, token, create]) => [id, { token, create }] as const),
]);

const legacySelections = new Set(presetEntries.flatMap(({ id, pluginIds }) => [id, ...pluginIds]));

export function compositionPermissions(enabled: ReadonlySet<string> = legacySelections) {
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

export function buildEntityWiring(
  resolveScope: WiringOptions["resolveScope"],
  templateEnv?: string,
  seedEnv?: string,
  now = () => new Date().toISOString(),
  idPrefixes?: WiringOptions["idPrefixes"],
) {
  const id = templateEnv?.trim().toLowerCase() || seedEnv?.trim().toLowerCase() || PRODUCT_MANAGEMENT_PRESET.id;
  const preset = presets.get(id) ?? presetEntries[0];
  return wireEntityPlugins(
    { resolveScope, pageSize: 200, now, ...(idPrefixes && { idPrefixes }) },
    new Set([preset.id, ...preset.pluginIds]),
  );
}

// Store-backed rules supply relations without pretending to be full entity schemas.
const indexedSchemas = [...registrations].map(([id, entry]): Parameters<typeof describeRelationIndex>[0][number] => {
  const schema = declaredEntitySchema(entry.token);
  if (schema?.prefix === id) return schema;
  if ("rule" in entry && entry.rule.prefix === id) {
    const { prefix, relations } = entry.rule;
    return { prefix, relations };
  }
  throw new Error(`Missing relation schema for registered entity: ${id}`);
});
const migratedSchemas = new Map(
  indexedSchemas
    .filter(({ relations }) => relations.exact !== undefined)
    .map(({ prefix, relations }) => [prefix, new Set<string>(relations.out)]),
);
const isRemovedFromMigrated = (from: string, type: string): boolean => {
  const outgoing = migratedSchemas.get(from);
  return outgoing !== undefined && !outgoing.has(type);
};
const exactRelationTypes = new Set(
  indexedSchemas.flatMap(({ relations }) => relations.exact?.map((edge) => edge.relation) ?? []),
);
const exactSourcesByRelation = new Map<string, Set<string>>();
const legacySourcesByRelation = new Map<string, Set<string>>();
const legacyEndpointsBySource = new Map<string, Set<string>>();
for (const { prefix, relations } of indexedSchemas) {
  const exactForPrefix = new Set(relations.exact?.map((edge) => edge.relation) ?? []);
  for (const relation of exactForPrefix) {
    const sources = exactSourcesByRelation.get(relation) ?? new Set<string>();
    sources.add(prefix);
    exactSourcesByRelation.set(relation, sources);
  }
  for (const relation of relations.out) {
    if (exactForPrefix.has(relation)) continue;
    const sources = legacySourcesByRelation.get(relation) ?? new Set<string>();
    sources.add(prefix);
    legacySourcesByRelation.set(relation, sources);
    if (relations.endpoints && Object.hasOwn(relations.endpoints, relation)) {
      const withEndpoints = legacyEndpointsBySource.get(prefix) ?? new Set<string>();
      withEndpoints.add(relation);
      legacyEndpointsBySource.set(prefix, withEndpoints);
    }
  }
}
const acyclicRelations = new Set<string>(indexedSchemas.flatMap(({ relations }) => relations.acyclic ?? []));

export function entityAcyclicGroup(type: unknown): string | undefined {
  return typeof type === "string" && acyclicRelations.has(type) ? type : undefined;
}

let lastActive: readonly (typeof indexedSchemas)[number][] = [];
let lastKnown = new Set<string>();
let lastIndex = describeRelationIndex(lastActive);

export function workspaceRelationIndex(enabled: (id: string) => boolean) {
  const active = indexedSchemas.filter(({ prefix }) => enabled(prefix));
  const known = new Set([...registrations.keys()].filter((id) => enabled(id)));
  if (
    active.length === lastActive.length &&
    active.every((schema, i) => schema === lastActive[i]) &&
    known.size === lastKnown.size &&
    [...known].every((id) => lastKnown.has(id))
  )
    return lastIndex;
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
  lastActive = active;
  lastKnown = known;
  lastIndex = index;
  return index;
}

const isExactRelationType = (type: unknown): type is string => typeof type === "string" && exactRelationTypes.has(type);

export function allowsWorkspaceEntityRelation(
  type: unknown,
  from: unknown,
  to: unknown,
  enabled: (id: string) => boolean,
): boolean {
  if (typeof from === "string" && typeof type === "string" && isRemovedFromMigrated(from, type)) return false;
  if (!isExactRelationType(type)) return allowsLegacyRelation(type, from, to);
  if (typeof from !== "string" || typeof to !== "string") return false;
  return allowsIndexedRelation(type, from, to, enabled);
}

const allowsLegacySource = (type: string, from: string): boolean =>
  !exactSourcesByRelation.get(type)?.has(from) && (legacySourcesByRelation.get(type)?.has(from) ?? false);

const usesLegacyEndpoints = (type: string, from: string): boolean =>
  legacyEndpointsBySource.get(from)?.has(type) ?? false;

function allowsIndexedRelation(type: string, from: string, to: string, enabled: (id: string) => boolean): boolean {
  const outgoing = workspaceRelationIndex(enabled).outgoing.get(from) ?? [];
  const matches = (edge: { relation?: string | undefined; to: string }): boolean =>
    edge.relation === type && edge.to === to;
  if (outgoing.some((edge) => Boolean(edge.labels) && matches(edge))) return true;
  if (!enabled(from) || !enabled(to) || !allowsLegacySource(type, from)) return false;
  if (usesLegacyEndpoints(type, from) && !outgoing.some(matches)) return false;
  return allowsLegacyRelation(type, from, to);
}

export function allowsEntityRelation(type: unknown, from: unknown, to: unknown): boolean {
  return allowsWorkspaceEntityRelation(type, from, to, () => true);
}

function allowsLegacyRelation(type: unknown, from: unknown, to: unknown): boolean {
  const adr = ADR_TYPE_RULE.prefix;
  if (from !== adr && to !== adr) return true;
  const policies: Readonly<Record<string, readonly [readonly string[], readonly string[]]>> =
    ADR_TYPE_RULE.relations.endpoints;
  const rule = typeof type === "string" && Object.hasOwn(policies, type) ? policies[type] : undefined;
  return !rule || (rule[0].some((kind) => kind === from) && rule[1].some((kind) => kind === to));
}

function activeParents(schema: NonNullable<ReturnType<typeof declaredEntitySchema>>) {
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
const isCodeSchema = (schema: ReturnType<typeof declaredEntitySchema>) => Boolean(schema?.kind.startsWith("code."));
const ADR_PUBLICATION = {
  fields: {
    status: { type: "value-set-value", values: ["proposed", "accepted", "superseded", "deprecated", "rejected"] },
  },
  grounding: { blocks: [], publication: { field: "status", values: ["accepted"] } },
} as const;
const isSystemConfigSchema = (schema: ReturnType<typeof declaredEntitySchema>) => schema?.systemConfig === true;
export function entityReferencePolicy(node: Readonly<Record<string, unknown>>) {
  const type = node["entityType"];
  const entry = [...registrations].find(([id]) => id === type)?.[1];
  const schema = entry && declaredEntitySchema(entry.token);
  const effectiveSchema = type === ADR_TYPE_RULE.prefix ? ADR_PUBLICATION : schema;
  const published = isEntityPublished(effectiveSchema, node);
  const grounding = resolveGroundingPolicy(effectiveSchema, node);
  const enforceParents = Boolean(schema && (schema.grounding ? published : node["status"] === "active"));
  return {
    systemConfig: isSystemConfigSchema(schema),
    requirementCoverage: isCodeSchema(schema),
    ...grounding,
    published,
    registeredTarget: (kind: unknown) => [...registrations.keys()].some((id) => id === kind),
    requiredRelations: [...grounding.requiredRelations, ...(enforceParents && schema ? activeParents(schema) : [])],
  };
}
