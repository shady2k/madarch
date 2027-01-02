import assert from "node:assert/strict";
import test from "node:test";
import {
  allowsEntityRelation,
  allowsWorkspaceEntityRelation,
  workspaceRelationIndex,
} from "../apps/madarch/src/entities.ts";
import { graph } from "../packages/contracts/graph/src/index.ts";
import { safeApply } from "../packages/entity-runtime/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
import { isEntityPublished, resolveGroundingPolicy } from "../packages/entity-runtime/src/grounding.ts";
import { describeRelationIndex } from "../packages/entity-runtime/src/schema.ts";
import { schema as apiOperation } from "../plugins/entity/api-operation/src/schema.ts";
import { schema as boundedContext } from "../plugins/entity/bounded-context/src/schema.ts";
import { schema as contract } from "../plugins/entity/contract/src/schema.ts";
import { schema as domain } from "../plugins/entity/domain/src/schema.ts";
import { schema as externalSystem } from "../plugins/entity/external-system/src/schema.ts";
import { schema as moduleSchema } from "../plugins/entity/module/src/schema.ts";
import { schema as ruleCheck } from "../plugins/entity/rule-check/src/schema.ts";
import { schema as rule } from "../plugins/entity/rule/src/schema.ts";
import { schema as service } from "../plugins/entity/service/src/schema.ts";
import { schema as softwareSystem } from "../plugins/entity/software-system/src/schema.ts";

void test("architecture system and containment exact relations enforce declared triples", () => {
  assert.equal(allowsEntityRelation("architecture.serves-domain", "software-system", "domain"), true);
  assert.equal(allowsEntityRelation("architecture.serves-domain", "component", "domain"), false);
  assert.equal(allowsEntityRelation("architecture.serves-domain", "software-system", "contract"), false);
  assert.equal(allowsEntityRelation("c4.uses", "external-system", "external-system"), true);
  assert.equal(allowsEntityRelation("c4.uses", "external-system", "domain"), false);
  assert.equal(allowsEntityRelation("domain.contains", "domain", "domain"), true);
  assert.equal(allowsEntityRelation("domain.contains", "domain", "service"), false);
  assert.equal(allowsEntityRelation("ddd.context-domain", "bounded-context", "domain"), true);
  assert.equal(allowsEntityRelation("ddd.context-domain", "domain", "bounded-context"), false);
  assert.equal(allowsEntityRelation("software-system.contains", "software-system", "software-system"), true);
  assert.equal(allowsEntityRelation("software-system.contains", "software-system", "domain"), false);
  assert.equal(allowsEntityRelation("code.service.contains", "service", "service"), true);
  assert.equal(allowsEntityRelation("code.service.contains", "service", "domain"), false);
  assert.equal(allowsEntityRelation("service-system", "service", "software-system"), true);
  assert.equal(allowsEntityRelation("service-system", "service", "domain"), false);
});

void test("architecture module, contract, and rule exact relations enforce declared triples", () => {
  assert.equal(allowsEntityRelation("code.module.contains", "module", "module"), true);
  assert.equal(allowsEntityRelation("code.module.contains", "module", "domain"), false);
  assert.equal(allowsEntityRelation("code.module-folder", "module", "directory"), true);
  assert.equal(allowsEntityRelation("code.module-folder", "module", "repository"), false);
  assert.equal(allowsEntityRelation("code.module-repository", "module", "repository"), true);
  assert.equal(allowsEntityRelation("code.module-repository", "module", "directory"), false);
  assert.equal(allowsEntityRelation("code.contract-repository", "contract", "repository"), true);
  assert.equal(allowsEntityRelation("code.contract-repository", "contract", "domain"), false);
  assert.equal(allowsEntityRelation("code.operation-contract", "api-operation", "contract"), true);
  assert.equal(allowsEntityRelation("code.operation-contract", "contract", "api-operation"), false);
  assert.equal(allowsEntityRelation("enforced-by", "rule", "file"), true);
  assert.equal(allowsEntityRelation("enforced-by", "rule", "symbol"), true);
  assert.equal(allowsEntityRelation("enforced-by", "rule", "domain"), false);
  assert.equal(allowsEntityRelation("rule-check-rule", "rule-check", "rule"), true);
  assert.equal(allowsEntityRelation("rule-check-rule", "rule", "rule-check"), false);
});

void test("architecture relation index builds both sides from one declaration", () => {
  const index = describeRelationIndex([
    domain,
    boundedContext,
    softwareSystem,
    externalSystem,
    service,
    moduleSchema,
    contract,
    apiOperation,
    rule,
    ruleCheck,
  ]);
  const checkPair = (from: string, relation: string, to: string) => {
    const out = index.outgoing.get(from)?.find((edge) => edge.relation === relation);
    const inv = index.inverse.get(to)?.find((edge) => edge.relation === relation);
    assert.ok(out?.labels?.ru[1]);
    assert.equal(out, inv);
  };
  checkPair("software-system", "architecture.serves-domain", "domain");
  checkPair("external-system", "c4.uses", "external-system");
  checkPair("api-operation", "code.operation-contract", "contract");
});

void test("api-operation and contract do not overlap generic partOf/contains on either side", () => {
  assert.equal(apiOperation.relations.out.includes("partOf" as never), false);
  assert.equal(apiOperation.relations.in.includes("contains" as never), false);
  assert.equal(contract.relations.out.includes("contains" as never), false);
  assert.equal(contract.relations.out.includes("partOf" as never), false);
  assert.equal(contract.relations.in.includes("partOf" as never), false);
});

void test("service without status stays published for refs and does not block initial create", () => {
  assert.equal(isEntityPublished(service, { name: "billing" }), true);
  assert.equal(resolveGroundingPolicy(service, { name: "billing" }).requiredRelations.length, 0);
  assert.equal(
    resolveGroundingPolicy(service, { name: "billing", fillMode: "deterministic" }).requiredRelations.length,
    1,
  );
});

void test("workspace enablement gates exact architecture relations", () => {
  const active = new Set(["software-system", "domain"]);
  const enabled = (id: string) => active.has(id);
  assert.equal(allowsWorkspaceEntityRelation("architecture.serves-domain", "software-system", "domain", enabled), true);
  active.delete("domain");
  assert.equal(
    allowsWorkspaceEntityRelation("architecture.serves-domain", "software-system", "domain", enabled),
    false,
  );
});

void test("store-backed architecture triples enforce exact direction and workspace enablement", () => {
  assert.equal(allowsEntityRelation("component.implemented-by", "service", "module"), false);
  const triples = [
    ["service", "container.contains-component", "component"],
    ["rule", "based-on", "adr"],
    ["adr", "doc.adr-system", "software-system"],
    ["adr", "informs", "research"],
    ["component", "component.implemented-by", "module"],
  ] as const;
  for (const [from, relation, to] of triples) {
    const enabled = (id: string) => id === from || id === to;
    const index = workspaceRelationIndex(enabled);
    const edge = index.outgoing.get(from)?.find((e) => e.relation === relation && e.to === to);
    assert.ok(edge?.labels?.ru[1], relation);
    assert.ok(index.inverse.get(to)?.includes(edge), relation);
    assert.equal(allowsWorkspaceEntityRelation(relation, from, to, enabled), true, relation);
    assert.equal(
      allowsWorkspaceEntityRelation(relation, from, to, (id) => id === from),
      false,
      relation,
    );
    assert.equal(
      allowsWorkspaceEntityRelation(relation, from, to, (id) => id === to),
      false,
      relation,
    );
    assert.equal(allowsEntityRelation(relation, to, from), false, relation);
  }
});

const scope = {
  graphId: "architecture-test",
  subject: "test",
  revision: "1",
  audit: {
    actor: { kind: "user", id: "test", name: "Test" },
    via: "web",
    effectivePrincipal: { id: "test", revision: "1", scope: { permissions: ["graph.write"] } },
  },
} as const;

function graphKernel() {
  const plugins = [createMemoryGraphStorage(), createGraph(allowsEntityRelation)];
  return createKernel({
    plugins,
    grants: Object.fromEntries(
      plugins.map(({ manifest }) => [manifest.id, { read: manifest.requires, provide: manifest.provides }]),
    ),
  });
}

void test("graph writes reject a service implementation edge and accept a component implementation edge", async () => {
  const kernel = graphKernel();
  await kernel.start();
  try {
    await kernel.use(graph, async (service) => {
      const write = (kind: "service" | "component") =>
        safeApply(
          service,
          scope,
          kind,
          [
            { kind: "node", value: { id: kind, entityType: kind, version: 1 } },
            { kind: "node", value: { id: "module", entityType: "module", version: 1 } },
            {
              kind: "edge",
              value: {
                id: `edge-${kind}`,
                fromId: kind,
                toId: "module",
                relationType: "component.implemented-by",
                active: true,
              },
            },
          ],
          new AbortController().signal,
        );
      const bad = await write("service");
      assert.equal(bad.outcome, "rolled_back");
      assert.equal(bad.reason, "edge_blocked");
      const good = await write("component");
      assert.equal(good.outcome, "committed", JSON.stringify(good));
    });
  } finally {
    await kernel.stop();
  }
});
