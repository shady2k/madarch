import assert from "node:assert/strict";
import { it } from "node:test";
import { graph } from "../packages/contracts/graph/src/index.ts";
import { operations, type OperationContext } from "../packages/contracts/operations/src/index.ts";
import { createEntityAdr, entityAdr } from "../plugins/entity/adr/src/index.ts";
import { createEntityBoundedContext, entityBoundedContext } from "../plugins/entity/bounded-context/src/index.ts";
import { createEntityComponent, entityComponent } from "../plugins/entity/component/src/index.ts";
import { createEntityContract, entityContract } from "../plugins/entity/contract/src/index.ts";
import {
  createEntityCrosscuttingConcept,
  entityCrosscuttingConcept,
} from "../plugins/entity/crosscutting-concept/src/index.ts";
import { createEntityDatabase, entityDatabase } from "../plugins/entity/database/src/index.ts";
import { createEntityDeployment, entityDeployment } from "../plugins/entity/deployment/src/index.ts";
import { createEntityDiagram, entityDiagram } from "../plugins/entity/diagram/src/index.ts";
import { createEntityDirectory, entityDirectory } from "../plugins/entity/directory/src/index.ts";
import { createEntityDocument, entityDocument } from "../plugins/entity/document/src/index.ts";
import { createEntityDomain, entityDomain } from "../plugins/entity/domain/src/index.ts";
import { createEntityEnvironment, entityEnvironment } from "../plugins/entity/environment/src/index.ts";
import { createEntityFile, entityFile } from "../plugins/entity/file/src/index.ts";
import { createEntityGlossaryTerm, entityGlossaryTerm } from "../plugins/entity/glossary-term/src/index.ts";
import { createEntityHost, entityHost } from "../plugins/entity/host/src/index.ts";
import { createEntityIdea, entityIdea } from "../plugins/entity/idea/src/index.ts";
import { createEntityMilestone, entityMilestone } from "../plugins/entity/milestone/src/index.ts";
import { createEntityModule, entityModule } from "../plugins/entity/module/src/index.ts";
import { createEntityOpenQuestion, entityOpenQuestion } from "../plugins/entity/open-question/src/index.ts";
import { createEntityApiOperation, entityApiOperation } from "../plugins/entity/api-operation/src/index.ts";
import { createEntityPerson, entityPerson } from "../plugins/entity/person/src/index.ts";
import { createEntityRepository, entityRepository } from "../plugins/entity/repository/src/index.ts";
import { createEntityRequirement, entityRequirement } from "../plugins/entity/requirement/src/index.ts";
import { createEntityResearch, entityResearch } from "../plugins/entity/research/src/index.ts";
import { createEntityRule, entityRule } from "../plugins/entity/rule/src/index.ts";
import { createEntityRuleCheck, entityRuleCheck } from "../plugins/entity/rule-check/src/index.ts";
import { createEntityService, entityService } from "../plugins/entity/service/src/index.ts";
import { createEntitySoftwareSystem, entitySoftwareSystem } from "../plugins/entity/software-system/src/index.ts";
import { createEntityStatement, entityStatement } from "../plugins/entity/statement/src/index.ts";
import { createEntitySymbol, entitySymbol } from "../plugins/entity/symbol/src/index.ts";
import { createEntityTable, entityTable } from "../plugins/entity/table/src/index.ts";
import { createEntityTask, entityTask } from "../plugins/entity/task/src/index.ts";
import { createEntityUseCase, entityUseCase } from "../plugins/entity/use-case/src/index.ts";
import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraph, createTestHost } from "./dev-workspace-graph.ts";

import { createEntityStateMachine, entityStateMachine } from "../plugins/entity/state-machine/src/index.ts";
import { createEntityState, entityState } from "../plugins/entity/state/src/index.ts";
import { createEntityTransition, entityTransition } from "../plugins/entity/transition/src/index.ts";
import { createEntityStateEvent, entityStateEvent } from "../plugins/entity/state-event/src/index.ts";
import { createEntityRuntimeScenario, entityRuntimeScenario } from "../plugins/entity/runtime-scenario/src/index.ts";
import { createEntityScenarioStep, entityScenarioStep } from "../plugins/entity/scenario-step/src/index.ts";
import { createEntityExternalSystem, entityExternalSystem } from "../plugins/entity/external-system/src/index.ts";
import { createEntityTechnology, entityTechnology } from "../plugins/entity/technology/src/index.ts";
import {
  createEntityAcceptanceCriterion,
  entityAcceptanceCriterion,
} from "../plugins/entity/acceptance-criterion/src/index.ts";
import { createEntityCommit, entityCommit } from "../plugins/entity/commit/src/index.ts";
import { createEntityTestCase, entityTestCase } from "../plugins/entity/test-case/src/index.ts";
import { createEntityTestResult, entityTestResult } from "../plugins/entity/test-result/src/index.ts";
import { createEntityDefect, entityDefect } from "../plugins/entity/defect/src/index.ts";
import { createEntityRelease, entityRelease } from "../plugins/entity/release/src/index.ts";
import { createEntityCiWorkflow, entityCiWorkflow } from "../plugins/entity/ci-workflow/src/index.ts";
import { createEntityCiJob, entityCiJob } from "../plugins/entity/ci-job/src/index.ts";
import { createEntityIncident, entityIncident } from "../plugins/entity/incident/src/index.ts";
import { createEntityKnownIssue, entityKnownIssue } from "../plugins/entity/known-issue/src/index.ts";
import { createEntityProduct, entityProduct } from "../plugins/entity/product/src/index.ts";
import { createEntityGoal, entityGoal } from "../plugins/entity/goal/src/index.ts";
import { createEntityPersona, entityPersona } from "../plugins/entity/persona/src/index.ts";
import { createEntityFeature, entityFeature } from "../plugins/entity/feature/src/index.ts";
import { createEntityOrganization, entityOrganization } from "../plugins/entity/organization/src/index.ts";
import { createEntityTeam, entityTeam } from "../plugins/entity/team/src/index.ts";
import { createEntityRole, entityRole } from "../plugins/entity/role/src/index.ts";
import { createEntityNote, entityNote } from "../plugins/entity/note/src/index.ts";

const cases = [
  ["adr", entityAdr, createEntityAdr],
  ["bounded-context", entityBoundedContext, createEntityBoundedContext],
  ["component", entityComponent, createEntityComponent],
  ["contract", entityContract, createEntityContract],
  ["crosscutting-concept", entityCrosscuttingConcept, createEntityCrosscuttingConcept],
  ["database", entityDatabase, createEntityDatabase],
  ["deployment", entityDeployment, createEntityDeployment],
  ["diagram", entityDiagram, createEntityDiagram],
  ["directory", entityDirectory, createEntityDirectory],
  ["document", entityDocument, createEntityDocument],
  ["domain", entityDomain, createEntityDomain],
  ["environment", entityEnvironment, createEntityEnvironment],
  ["file", entityFile, createEntityFile],
  ["glossary-term", entityGlossaryTerm, createEntityGlossaryTerm],
  ["host", entityHost, createEntityHost],
  ["idea", entityIdea, createEntityIdea],
  ["milestone", entityMilestone, createEntityMilestone],
  ["module", entityModule, createEntityModule],
  ["open-question", entityOpenQuestion, createEntityOpenQuestion],
  ["api-operation", entityApiOperation, createEntityApiOperation],
  ["person", entityPerson, createEntityPerson],
  ["repository", entityRepository, createEntityRepository],
  ["requirement", entityRequirement, createEntityRequirement],
  ["research", entityResearch, createEntityResearch],
  ["rule", entityRule, createEntityRule],
  ["rule-check", entityRuleCheck, createEntityRuleCheck],
  ["service", entityService, createEntityService],
  ["software-system", entitySoftwareSystem, createEntitySoftwareSystem],
  ["statement", entityStatement, createEntityStatement],
  ["symbol", entitySymbol, createEntitySymbol],
  ["table", entityTable, createEntityTable],
  ["task", entityTask, createEntityTask],
  ["use-case", entityUseCase, createEntityUseCase],
  ["state-machine", entityStateMachine, createEntityStateMachine],
  ["state", entityState, createEntityState],
  ["transition", entityTransition, createEntityTransition],
  ["state-event", entityStateEvent, createEntityStateEvent],
  ["runtime-scenario", entityRuntimeScenario, createEntityRuntimeScenario],
  ["scenario-step", entityScenarioStep, createEntityScenarioStep],
  ["external-system", entityExternalSystem, createEntityExternalSystem],
  ["technology", entityTechnology, createEntityTechnology],
  ["acceptance-criterion", entityAcceptanceCriterion, createEntityAcceptanceCriterion],
  ["commit", entityCommit, createEntityCommit],
  ["test-case", entityTestCase, createEntityTestCase],
  ["test-result", entityTestResult, createEntityTestResult],
  ["defect", entityDefect, createEntityDefect],
  ["release", entityRelease, createEntityRelease],
  ["ci-workflow", entityCiWorkflow, createEntityCiWorkflow],
  ["ci-job", entityCiJob, createEntityCiJob],
  ["incident", entityIncident, createEntityIncident],
  ["known-issue", entityKnownIssue, createEntityKnownIssue],
  ["product", entityProduct, createEntityProduct],
  ["goal", entityGoal, createEntityGoal],
  ["persona", entityPersona, createEntityPersona],
  ["feature", entityFeature, createEntityFeature],
  ["organization", entityOrganization, createEntityOrganization],
  ["team", entityTeam, createEntityTeam],
  ["role", entityRole, createEntityRole],
  ["note", entityNote, createEntityNote],
] as const;

const resolveScope = (context: OperationContext) => ({
  graphId: context.workspaceId,
  revision: context.revision,
  subject: context.principal.id,
});

const EXPECTED_ID_PREFIXES: Readonly<Record<string, string>> = {
  "acceptance-criterion": "AC",
  adr: "ADR",
  defect: "DEF",
  document: "DOC",
  feature: "FEAT",
  "glossary-term": "GT",
  goal: "GOAL",
  idea: "IDEA",
  incident: "INC",
  milestone: "MS",
  "open-question": "OQ",
  product: "PROD",
  requirement: "FR",
  research: "RES",
  rule: "RULE",
  task: "TASK",
  "use-case": "UC",
};

void it("publishes uppercase ID prefixes only for reference artifacts", async () => {
  const providers = cases.map(([prefix, token]) => ({ prefix, owner: prefix, token }));
  const host = createTestHost(
    "reader",
    "presentation",
    providers.map((p) => p.prefix + ".read"),
  );
  const plugins = cases.map(([, , create]) => create({ resolveScope }));
  const kernel = createKernel({
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
    plugins: [
      createMemoryGraph().plugin,
      ...plugins,
      createOperations({ host, providers, validator: createContractValidator() }),
    ],
    grants: {
      "memory-graph": { read: [], provide: [graph] },
      operations: { read: providers.map((p) => p.token), provide: [operations] },
      ...Object.fromEntries(
        plugins.map((plugin) => [plugin.manifest.id, { read: [graph], provide: plugin.manifest.provides }]),
      ),
    },
  });
  await kernel.start();
  try {
    await kernel.use(operations, (api) => {
      const actual: Record<string, string> = {};
      for (const p of providers) {
        const idPrefix = api.describe(p.prefix + ".list")?.collection?.idPrefix;
        if (idPrefix !== undefined) actual[p.prefix] = idPrefix;
      }
      assert.deepEqual(actual, EXPECTED_ID_PREFIXES);
    });
  } finally {
    await kernel.stop();
  }
});
