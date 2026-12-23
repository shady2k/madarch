import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import assert from "node:assert/strict";
import { it } from "node:test";
import { graph } from "../packages/contracts/graph/src/index.ts";
import { operations, type OperationContext } from "../packages/contracts/operations/src/index.ts";
import { validateSchema } from "../packages/entity-runtime/src/schema.ts";
import { schema as fileSchema } from "../plugins/entity/file/src/schema.ts";
import { createEntityGlossaryTerm, entityGlossaryTerm } from "../plugins/entity/glossary-term/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createEntityAdr, entityAdr } from "../plugins/entity/adr/src/index.ts";
import { createEntityComponent, entityComponent } from "../plugins/entity/component/src/index.ts";
import { createEntityDeployment, entityDeployment } from "../plugins/entity/deployment/src/index.ts";
import { createEntityDiagram, entityDiagram } from "../plugins/entity/diagram/src/index.ts";
import { createEntityFile, entityFile } from "../plugins/entity/file/src/index.ts";
import { createEntityTask, entityTask } from "../plugins/entity/task/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraph, createTestHost } from "./dev-workspace-graph.ts";

const cases = [
  ["file", entityFile, createEntityFile, "path"],
  ["adr", entityAdr, createEntityAdr, "title", "summary"],
  ["component", entityComponent, createEntityComponent, "title", "summary"],
  ["deployment", entityDeployment, createEntityDeployment, "releaseVersion", "checkResult"],
  ["diagram", entityDiagram, createEntityDiagram, "title", "summary"],
  ["glossary-term", entityGlossaryTerm, createEntityGlossaryTerm, "name", "definition"],
  ["task", entityTask, createEntityTask, "title", "summary"],
] as const;

const columns: Readonly<Record<string, Record<string, readonly [string, string]>>> = {
  component: { componentKind: ["Component kind", "Вид компонента"], name: ["Name", "Имя"] },
  deployment: { releaseVersion: ["Release version", "Версия релиза"] },
  diagram: { format: ["Format", "Формат"] },
};

const resolveScope = (context: OperationContext) => ({
  graphId: context.workspaceId,
  revision: context.revision,
  subject: context.principal.id,
});

for (const [prefix, token, create, title, summary] of cases) {
  void it(`${prefix} publishes its schema and list row projection through the operation registry`, async () => {
    const providers = [{ prefix, owner: prefix, token }];
    const host = createTestHost("reader", "presentation", [`${prefix}.read`]);
    const kernel = createKernel({
      plugins: [
        createMemoryGraph().plugin,
        create({ resolveScope }),
        createOperations({ validator: createContractValidator(), host, providers }),
      ],
      grants: {
        "memory-graph": { read: [], provide: [graph.name] },
        operations: { read: [token.name], provide: [operations.name] },
        [`system.entity.${prefix}`]: { read: [graph.name], provide: [token.name] },
      },
    });
    await kernel.start();
    try {
      await kernel.use(operations, async (api) => {
        const col = api.describe(`${prefix}.list`)?.collection;
        assert.ok(col?.locales?.en && col.locales.ru);
        for (const [column, label] of Object.entries(columns[prefix] ?? {})) {
          assert.deepEqual([col.locales.en[`field-${column}`], col.locales.ru[`field-${column}`]], label);
        }
        const projection = col.schemaOperation;
        assert.equal(projection, `${prefix}.schema`);
        assert.equal(col.titleField, title);
        assert.equal(col.summaryField, summary);
        assert.ok(Object.isFrozen(col) && Object.isFrozen(col.locales.en));
        assert.ok(api.describe(projection));
        assert.ok(await api.invoke(projection, {}));
      });
    } finally {
      await kernel.stop();
    }
  });
}

void it("rejects a summary field not declared by the entity", () => {
  assert.throws(() => validateSchema({ ...fileSchema, summaryField: "unknown" }), /Undeclared field: unknown/);
});
