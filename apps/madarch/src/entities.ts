import { ADR_TYPE_RULE, createEntityAdr, entityAdr } from "@madarch/plugin-adr";
import { createEntityOpenQuestion, entityOpenQuestion } from "@madarch/plugin-open-question";
import { createEntityRule, entityRule } from "@madarch/plugin-rule";
import { createEntityComponent, entityComponent } from "@madarch/plugin-component";
import {
  DEV_WORKSPACE_PRESET,
  buildSeedDataset,
  createDevWorkspace,
  devWorkspace,
} from "@madarch/plugin-dev-workspace";
import { createEntityDiagram, entityDiagram } from "@madarch/plugin-diagram";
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
import { createEntityPerson, entityPerson } from "@madarch/plugin-person";
import { createEntityStatement, entityStatement } from "@madarch/plugin-statement";
import { createEntityTask, entityTask } from "@madarch/plugin-task";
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
import type { Host } from "./host.ts";
import type { MemoryGraphSeed } from "@madarch/plugin-graph-memory";

interface ScopeInput {
  readonly workspaceId: string;
  readonly principal: { readonly id: string };
  readonly revision: string;
}

type TemplateName = "product-management" | "dev-workspace";

const SEED_EPOCH = "1970-01-01T00:00:00.000Z";

const ENTITY_REGISTRY = {
  statement: { token: entityStatement, create: createEntityStatement },
  task: { token: entityTask, create: createEntityTask },
  requirement: { token: entityRequirement, create: createEntityRequirement },
  "use-case": { token: entityUseCase, create: createEntityUseCase },
  milestone: { token: entityMilestone, create: createEntityMilestone },
  adr: { token: entityAdr, create: createEntityAdr },
  "open-question": { token: entityOpenQuestion, create: createEntityOpenQuestion },
  rule: { token: entityRule, create: createEntityRule },
  diagram: { token: entityDiagram, create: createEntityDiagram },
  component: { token: entityComponent, create: createEntityComponent },
  "glossary-term": { token: entityGlossaryTerm, create: createEntityGlossaryTerm },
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

export function buildSeedRows(host: Host, seedEnv?: string): MemoryGraphSeed | undefined {
  const access = host.current();
  const mode = seedEnv?.trim().toLowerCase() ?? "";
  if (!access.workspaceId || mode !== "dev-workspace") return undefined;
  const dataset = buildSeedDataset(access.principal.id || "system");
  const items = [
    ...dataset.entities.map((value) => ({
      id: `node:${value.id}`,
      fact: { kind: "node", value },
      validFrom: SEED_EPOCH,
    })),
    ...dataset.edges.map((value) => ({
      id: `edge:${value.id}`,
      fact: { kind: "edge", value },
      validFrom: SEED_EPOCH,
    })),
  ];
  return { graphId: access.workspaceId, items };
}

function resolveTemplate(templateEnv?: string, seedEnv?: string): TemplateName {
  const explicit = templateEnv?.trim().toLowerCase() ?? "";
  if (explicit === "dev-workspace") return "dev-workspace";
  if (!explicit && seedEnv?.trim().toLowerCase() === "dev-workspace") return "dev-workspace";
  return "product-management";
}

export function buildEntityWiring(
  resolveScope: (ctx: ScopeInput) => { graphId: string; subject: string; revision: string },
  templateEnv?: string,
  seedEnv?: string,
  now = () => new Date().toISOString(),
) {
  const opts = { resolveScope, pageSize: 200, now };
  const template = resolveTemplate(templateEnv, seedEnv);
  const preset = template === "dev-workspace" ? DEV_WORKSPACE_PRESET : PRODUCT_MANAGEMENT_PRESET;
  const entityPlugins = preset.plugins.map((entry) => ENTITY_REGISTRY[entry.entityType].create(opts));
  const entityProviders = preset.plugins.map((entry) => ({
    token: ENTITY_REGISTRY[entry.entityType].token,
    owner: entry.owner,
    prefix: entry.prefix,
  }));
  const presetPlugin = template === "dev-workspace" ? createDevWorkspace(opts) : createProductManagement(opts);
  const presetProvider =
    template === "dev-workspace"
      ? { token: devWorkspace, owner: "dev-workspace", prefix: "dev" }
      : { token: productManagement, owner: "product-management", prefix: "template" };
  const code = buildCodeWiring(opts);
  const providers = [...entityProviders, ...code.providers, presetProvider];
  return {
    plugins: [...entityPlugins, ...code.plugins, presetPlugin],
    providers,
    grants: { ...preset.grants, ...code.grants },
    opReads: providers.map(({ token }) => token.name),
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
