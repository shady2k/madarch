import assert from "node:assert/strict";
import test from "node:test";
import { allowsEntityRelation, allowsWorkspaceEntityRelation } from "../apps/madarch/src/entities.ts";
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
