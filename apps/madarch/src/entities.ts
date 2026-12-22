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
import { createEntityDocument, entityDocument } from "@madarch/plugin-document";
import { createEntityEnvironment, entityEnvironment } from "@madarch/plugin-environment";
import { createEntityGlossaryTerm, entityGlossaryTerm } from "@madarch/plugin-glossary-term";
import { createEntityHost, entityHost } from "@madarch/plugin-host";
import { createEntityPerson, entityPerson } from "@madarch/plugin-person";
import { createEntityBlock, entityBlock } from "@madarch/plugin-block";
import { createEntityStatement, entityStatement } from "@madarch/plugin-statement";
import { createEntityTask, entityTask } from "@madarch/plugin-task";
import { createEntityUseCase, entityUseCase } from "@madarch/plugin-use-case";
import { createEntityBoundedContext, entityBoundedContext } from "@madarch/plugin-bounded-context";
import { createEntityContract, entityContract } from "@madarch/plugin-contract";
import { createEntityCrosscuttingConcept, entityCrosscuttingConcept } from "@madarch/plugin-crosscutting-concept";
import { createEntityDomain, entityDomain } from "@madarch/plugin-domain";
import { createEntityApiOperation, entityApiOperation } from "@madarch/plugin-api-operation";
import { createEntitySoftwareSystem, entitySoftwareSystem } from "@madarch/plugin-software-system";
import { buildCodeWiring } from "./code-entities.ts";
import type { Host } from "./host.ts";
import type { MemoryGraphSeed } from "@madarch/plugin-graph-memory";

interface ScopeInput {
  readonly workspaceId: string;
  readonly principal: { readonly id: string };
  readonly revision: string;
}

type EntityType =
  | "block"
  | "statement"
  | "task"
  | "requirement"
  | "use-case"
  | "milestone"
  | "adr"
  | "open-question"
  | "rule"
  | "diagram"
  | "component"
  | "glossary-term"
  | "person"
  | "document"
  | "environment"
  | "deployment"
  | "host"
  | "software-system"
  | "crosscutting-concept"
  | "domain"
  | "bounded-context"
  | "contract"
  | "api-operation";
type TemplateName = "product-management" | "dev-workspace";

const SEED_EPOCH = "1970-01-01T00:00:00.000Z";

const ENTITY_REGISTRY = {
  block: { token: entityBlock, create: createEntityBlock },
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
) {
  const opts = { resolveScope, pageSize: 200, now: () => new Date().toISOString() };
  const template = resolveTemplate(templateEnv, seedEnv);
  const preset = template === "dev-workspace" ? DEV_WORKSPACE_PRESET : PRODUCT_MANAGEMENT_PRESET;
  const entityPlugins = preset.plugins.map((entry) => ENTITY_REGISTRY[entry.entityType as EntityType].create(opts));
  const entityProviders = preset.plugins.map((entry) => ({
    token: ENTITY_REGISTRY[entry.entityType as EntityType].token,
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
