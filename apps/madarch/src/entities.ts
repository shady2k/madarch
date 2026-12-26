import { graph } from "@madarch/contract-graph";
import { ADR_TYPE_RULE, createEntityAdr, decidesRelation, entityAdr } from "@madarch/plugin-adr";
import { createEntityOpenQuestion, entityOpenQuestion } from "@madarch/plugin-open-question";
import { createEntityRule, entityRule } from "@madarch/plugin-rule";
import { createEntityRuleCheck, entityRuleCheck } from "@madarch/plugin-rule-check";
import { createEntityComponent, dependsOnRelation, entityComponent } from "@madarch/plugin-component";
import { DEV_WORKSPACE_PRESET, createDevWorkspace, devWorkspace } from "@madarch/plugin-dev-workspace";
import { createEntityDiagram, describesRelation, entityDiagram } from "@madarch/plugin-diagram";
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
import { blocksRelation, createEntityTask, entityTask, implementsRelation } from "@madarch/plugin-task";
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
import { buildCodeWiring } from "./code-entities.ts";

interface ScopeInput {
  readonly workspaceId: string;
  readonly principal: { readonly id: string };
  readonly revision: string;
}

type TemplateName = "product-management" | "dev-workspace";

const ENTITY_REGISTRY = {
  statement: { token: entityStatement, create: createEntityStatement },
  task: { token: entityTask, create: createEntityTask },
  requirement: { token: entityRequirement, create: createEntityRequirement },
  "use-case": { token: entityUseCase, create: createEntityUseCase },
  milestone: { token: entityMilestone, create: createEntityMilestone },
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
} as const;

function resolveTemplate(templateEnv?: string, seedEnv?: string): TemplateName {
  const explicit = templateEnv?.trim().toLowerCase() ?? "";
  if (explicit === "dev-workspace") return "dev-workspace";
  if (!explicit && seedEnv?.trim().toLowerCase() === "dev-workspace") return "dev-workspace";
  return "product-management";
}

type WiringOptions = {
  readonly resolveScope: (ctx: ScopeInput) => { graphId: string; subject: string; revision: string };
  readonly pageSize: number;
  readonly now: () => string;
  readonly idPrefixes?: (ctx: Pick<ScopeInput, "workspaceId">) => Readonly<Record<string, string>> | undefined;
};
function buildPreset(template: TemplateName, opts: WiringOptions) {
  const devSeedRelations = {
    implements: implementsRelation,
    blocks: blocksRelation,
    decides: decidesRelation,
    describes: describesRelation,
    depends_on: dependsOnRelation,
  };
  const plugin =
    template === "dev-workspace"
      ? createDevWorkspace({ ...opts, relations: devSeedRelations })
      : createProductManagement(opts);
  const provider =
    template === "dev-workspace"
      ? { token: devWorkspace, owner: "dev-workspace", prefix: "dev" }
      : { token: productManagement, owner: "product-management", prefix: "template" };
  const preset = template === "dev-workspace" ? DEV_WORKSPACE_PRESET : PRODUCT_MANAGEMENT_PRESET;
  return { preset, plugin, provider };
}
export function buildEntityWiring(
  resolveScope: (ctx: ScopeInput) => { graphId: string; subject: string; revision: string },
  templateEnv?: string,
  seedEnv?: string,
  now = () => new Date().toISOString(),
  idPrefixes?: (ctx: Pick<ScopeInput, "workspaceId">) => Readonly<Record<string, string>> | undefined,
) {
  const opts = { resolveScope, pageSize: 200, now, ...(idPrefixes ? { idPrefixes } : {}) };
  const template = resolveTemplate(templateEnv, seedEnv);
  const { preset, plugin: presetPlugin, provider: presetProvider } = buildPreset(template, opts);
  const entries = preset.plugins.flatMap(({ entityType, owner, prefix }) =>
    entityType === "service" ? [] : [{ ...ENTITY_REGISTRY[entityType], owner, prefix }],
  );
  const entityPlugins = entries.map(({ create }) => create(opts));
  const entityProviders = entries.map(({ token, owner, prefix }) => ({ token, owner, prefix }));
  const code = buildCodeWiring(opts);
  const providers = [...entityProviders, ...code.providers, presetProvider];
  const entityGrants = Object.fromEntries(
    entityPlugins.map((plugin) => [plugin.manifest.id, { read: [graph], provide: plugin.manifest.provides }]),
  );
  return {
    plugins: [...entityPlugins, ...code.plugins, presetPlugin],
    providers,
    grants: { ...preset.grants, ...entityGrants, ...code.grants },
    opReads: providers.map(({ token }) => token),
  };
}

export function allowsEntityRelation(type: unknown, from: unknown, to: unknown): boolean {
  const adr = ADR_TYPE_RULE.prefix;
  if (from !== adr && to !== adr) return true;
  const policies: Readonly<Record<string, readonly [readonly string[], readonly string[]]>> =
    ADR_TYPE_RULE.relations.endpoints;
  const rule = typeof type === "string" && Object.hasOwn(policies, type) ? policies[type] : undefined;
  return !rule || (rule[0].some((kind) => kind === from) && rule[1].some((kind) => kind === to));
}
