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
import { createEntityMilestone, entityMilestone } from "../plugins/entity/milestone/src/index.ts";
import { createEntityModule, entityModule } from "../plugins/entity/module/src/index.ts";
import { createEntityOpenQuestion, entityOpenQuestion } from "../plugins/entity/open-question/src/index.ts";
import { createEntityApiOperation, entityApiOperation } from "../plugins/entity/api-operation/src/index.ts";
import { createEntityPerson, entityPerson } from "../plugins/entity/person/src/index.ts";
import { createEntityRepository, entityRepository } from "../plugins/entity/repository/src/index.ts";
import { createEntityRequirement, entityRequirement } from "../plugins/entity/requirement/src/index.ts";
import { createEntityRule, entityRule } from "../plugins/entity/rule/src/index.ts";
import { createEntityService, entityService } from "../plugins/entity/service/src/index.ts";
import { createEntitySoftwareSystem, entitySoftwareSystem } from "../plugins/entity/software-system/src/index.ts";
import { createEntityStatement, entityStatement } from "../plugins/entity/statement/src/index.ts";
import { createEntitySymbol, entitySymbol } from "../plugins/entity/symbol/src/index.ts";
import { createEntityTable, entityTable } from "../plugins/entity/table/src/index.ts";
import { createEntityTask, entityTask } from "../plugins/entity/task/src/index.ts";
import { createEntityUseCase, entityUseCase } from "../plugins/entity/use-case/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraph, createTestHost } from "./dev-workspace-graph.ts";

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
  ["milestone", entityMilestone, createEntityMilestone],
  ["module", entityModule, createEntityModule],
  ["open-question", entityOpenQuestion, createEntityOpenQuestion],
  ["api-operation", entityApiOperation, createEntityApiOperation],
  ["person", entityPerson, createEntityPerson],
  ["repository", entityRepository, createEntityRepository],
  ["requirement", entityRequirement, createEntityRequirement],
  ["rule", entityRule, createEntityRule],
  ["service", entityService, createEntityService],
  ["software-system", entitySoftwareSystem, createEntitySoftwareSystem],
  ["statement", entityStatement, createEntityStatement],
  ["symbol", entitySymbol, createEntitySymbol],
  ["table", entityTable, createEntityTable],
  ["task", entityTask, createEntityTask],
  ["use-case", entityUseCase, createEntityUseCase],
] as const;

const resolveScope = (context: OperationContext) => ({
  graphId: context.workspaceId,
  revision: context.revision,
  subject: context.principal.id,
});

void it("publishes distinct ID prefixes for all 30 entity collections", async () => {
  const providers = cases.map(([prefix, token]) => ({ prefix, owner: prefix, token }));
  const host = createTestHost(
    "reader",
    "presentation",
    providers.map((p) => p.prefix + ".read"),
  );
  const kernel = createKernel({
    plugins: [
      createMemoryGraph().plugin,
      ...cases.map(([, , create]) => create({ resolveScope })),
      createOperations({ host, providers }),
    ],
    grants: {
      "memory-graph": { read: [], provide: [graph.name] },
      operations: { read: providers.map((p) => p.token.name), provide: [operations.name] },
      ...Object.fromEntries(
        providers.map((p) => ["system.entity." + p.prefix, { read: [graph.name], provide: [p.token.name] }]),
      ),
    },
  });
  await kernel.start();
  try {
    await kernel.use(operations, (api) => {
      const ids = providers.map((p) => api.describe(p.prefix + ".list")?.collection?.idPrefix);
      for (const id of ids) assert.ok(id?.endsWith("-"));
      assert.equal(new Set(ids).size, 30);
    });
  } finally {
    await kernel.stop();
  }
});
