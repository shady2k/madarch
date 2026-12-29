import assert from "node:assert/strict";
import { test } from "bun:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Audit } from "../packages/contracts/audit/src/index.ts";
import type { GraphTransaction, Justification, Scope } from "../packages/contracts/graph/src/index.ts";
import type { UiComponentContext, UiObjectBinding, UiObjectModel } from "../packages/contracts/ui/src/index.ts";
import { checkGroundingPolicy, resolveGroundingPolicy } from "../packages/entity-runtime/src/grounding.ts";
import { validateEntityDag, type Declaration } from "../gates/entity-dag.ts";
import { validateEvidence, validateReferences, type NodeWritePolicy } from "../plugins/data/graph/src/evidence.ts";
import { fragmentTextDigest, sha256Hex } from "../plugins/data/graph/src/grounding.ts";
import { BodyRegion } from "../plugins/page/object/src/regions.tsx";
import type { UiButtonProps, UiDisclosureProps } from "../packages/contracts/ui/src/index.ts";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import DisclosurePlugin from "../plugins/ui/disclosure/src/browser.tsx";
import { schema as boundedContextSchema } from "../plugins/entity/bounded-context/src/schema.ts";
import { schema as defectSchema } from "../plugins/entity/defect/src/schema.ts";
import { schema as hypothesisSchema } from "../plugins/entity/hypothesis/src/schema.ts";
import { schema as knownIssueSchema } from "../plugins/entity/known-issue/src/schema.ts";
import { schema as milestoneSchema } from "../plugins/entity/milestone/src/schema.ts";
import { schema as moduleSchema } from "../plugins/entity/module/src/schema.ts";
import { schema as requirementSchema } from "../plugins/entity/requirement/src/schema.ts";
import { schema as reviewFindingSchema } from "../plugins/entity/review-finding/src/schema.ts";
import { schema as ruleSchema } from "../plugins/entity/rule/src/schema.ts";
import { schema as serviceSchema } from "../plugins/entity/service/src/schema.ts";
import { schema as stateEventSchema } from "../plugins/entity/state-event/src/schema.ts";
import { schema as teamSchema } from "../plugins/entity/team/src/schema.ts";
import { schema as transitionSchema } from "../plugins/entity/transition/src/schema.ts";
import { schema as userJourneySchema } from "../plugins/entity/user-journey/src/schema.ts";
import { schema as userStorySchema } from "../plugins/entity/user-story/src/schema.ts";

const EPOCH = "2026-01-01T00:00:00.000Z";
const SCHEMAS: Readonly<Record<string, Record<string, unknown>>> = {
  module: moduleSchema,
  "bounded-context": boundedContextSchema,
  service: serviceSchema,
  team: teamSchema,
  milestone: milestoneSchema,
  hypothesis: hypothesisSchema,
  requirement: requirementSchema,
  "user-story": userStorySchema,
  defect: defectSchema,
  "known-issue": knownIssueSchema,
  "review-finding": reviewFindingSchema,
  "state-event": stateEventSchema,
  "user-journey": userJourneySchema,
  rule: ruleSchema,
  transition: transitionSchema,
};

const KNOWN_TYPES = new Set([
  ...Object.keys(SCHEMAS),
  "repository",
  "domain",
  "software-system",
  "organization",
  "product",
  "goal",
  "feature",
  "persona",
  "role",
  "use-case",
  "pull-request",
  "design-frame",
  "screen",
  "file",
  "state-machine",
  "document",
  "statement",
]);

const nodeRow = (id: string, entityType: string, value: Record<string, unknown> = {}): Justification => ({
  id: `node:${id}`,
  validFrom: EPOCH,
  fact: { kind: "node", value: { id, entityType, ...value } },
});

const edgeRow = (
  fromId: string,
  relationType: string,
  toId: string,
  extra: Record<string, unknown> = {},
): Justification => ({
  id: `edge:${fromId}:${relationType}:${toId}`,
  validFrom: EPOCH,
  fact: {
    kind: "edge",
    value: { id: `${fromId}:${relationType}:${toId}`, fromId, toId, relationType, active: true, ...extra },
  },
});

const memTx = (rows: readonly Justification[]): GraphTransaction => {
  const map = new Map(rows.map((r) => [r.id, r]));
  return {
    getByIds: (ids: readonly string[]) => Promise.resolve(ids.flatMap((id) => (map.has(id) ? [map.get(id)!] : []))),
    liveEdges: (endpoint: string) =>
      Promise.resolve(
        rows.filter((r) => {
          const v = (r.fact as { kind?: string; value?: { fromId?: string; toId?: string } }).value;
          return (
            !r.revokedAt &&
            (r.fact as { kind?: string }).kind === "edge" &&
            (v?.fromId === endpoint || v?.toId === endpoint)
          );
        }),
      ),
    put: () => Promise.resolve(),
  } as unknown as GraphTransaction;
};

const agentAudit: Audit = {
  actor: { id: "agent-1", kind: "agent" },
  effectivePrincipal: { id: "agent-1", kind: "agent", scope: { permissions: [] } },
  via: "automation:fill",
} as unknown as Audit;
const agentScope: Scope = { graphId: "g1", subject: "agent-1", revision: "1", audit: agentAudit };

const policy: NodeWritePolicy = (node) => {
  const t = String(node["entityType"] ?? "");
  const schema = SCHEMAS[t] as Parameters<typeof resolveGroundingPolicy>[0];
  if (!schema) return undefined;
  const g = resolveGroundingPolicy(schema, node);
  const keyEdge = (schema as { keyEdge?: { relationType: string; target: string; side: string } }).keyEdge;
  const parentRules =
    node["status"] === "active" && keyEdge
      ? [
          {
            relation: keyEdge.relationType,
            targets: [keyEdge.target],
            count: 1,
            parent: true,
            incoming: keyEdge.side === "to",
          },
        ]
      : [];
  return {
    ...g,
    registeredTarget: (k: unknown) => KNOWN_TYPES.has(String(k)),
    requiredRelations: [...g.requiredRelations, ...parentRules],
  };
};

async function groundedRowsFor(entityId: string, field: string, text: string) {
  const ev = { source: "repo", path: "README.md", commitSha: "abc1234", lineStart: 1, lineEnd: 1 };
  const doc = nodeRow("doc-1", "document", { fillMode: "deterministic", content: text, evidence: ev });
  const srcDigest = await sha256Hex(text);
  const fragDigest = await fragmentTextDigest(text);
  const stmtId = `st-${entityId}-${field}`;
  const stmt = nodeRow(stmtId, "statement", {
    authorKind: "agent",
    acceptance: "proposed",
    freshness: "fresh",
    fragmentField: field,
    fragmentId: field,
    fragmentDigest: fragDigest,
  });
  const ground = edgeRow(stmtId, "grounded-in", "doc-1", { evidence: { ...ev, digest: srcDigest } });
  const has = edgeRow(entityId, "has-statement", stmtId);
  return [doc, stmt, ground, has];
}

test("all 14 Step 2A schemas pass checkGroundingPolicy and declare has-statement", () => {
  for (const [name, schema] of Object.entries(SCHEMAS)) {
    if (name === "transition") continue;
    checkGroundingPolicy(schema as Parameters<typeof checkGroundingPolicy>[0]);
    const rels = schema["relations"] as { out: readonly string[] };
    assert.ok(rels.out.includes("has-statement"), `${name} must declare has-statement in relations.out`);
    assert.ok(Boolean(schema["grounding"]), `${name} must declare grounding`);
  }
  // Hard DAG ownership with legacy unscoped ID preservation
  assert.equal(moduleSchema.dag, "dependencies");
  assert.equal(moduleSchema.legacyUnscopedId, true);
  assert.equal(moduleSchema.keyEdge.relationType, "code.module-repository");
  assert.equal(moduleSchema.keyEdge.target, "repository");
  assert.ok(moduleSchema.relations.out.includes("code.module-folder"));
  assert.equal(boundedContextSchema.dag, "dependencies");
  assert.equal(boundedContextSchema.legacyUnscopedId, true);
  assert.equal(boundedContextSchema.keyEdge.relationType, "ddd.context-domain");
  assert.equal(boundedContextSchema.keyEdge.target, "domain");
});

test("gates/entity-dag rejects schema declaring grounding without has-statement", () => {
  const decl: Declaration = {
    kind: "sample",
    file: "plugins/entity/sample/src/schema.ts",
    sources: ["local.sample"],
    mode: "root",
    hasGrounding: true,
    relations: [],
    out: [],
    in: [],
    parents: [],
  };
  const violations = validateEntityDag([decl]);
  assert.ok(violations.some((v) => v.message.includes("has-statement")));
});

test("Step 2A publication relation rules enforce minCount, incoming parent chain, and published use-cases", async () => {
  const txt = "Verified source text";
  const cases: {
    id: string;
    type: string;
    field: string;
    nodeVal: Record<string, unknown>;
    extraMissing: Justification[];
    extraValid: Justification[];
    expectedMissingField: string;
  }[] = [
    {
      id: "mod-1",
      type: "module",
      field: "responsibility",
      nodeVal: { status: "active", responsibility: txt },
      extraMissing: [nodeRow("dir-1", "directory"), edgeRow("mod-1", "code.module-folder", "dir-1")],
      extraValid: [nodeRow("repo-1", "repository"), edgeRow("mod-1", "code.module-repository", "repo-1")],
      expectedMissingField: "code.module-repository",
    },
    {
      id: "bc-1",
      type: "bounded-context",
      field: "description",
      nodeVal: { status: "active", description: txt },
      extraMissing: [],
      extraValid: [nodeRow("dom-1", "domain"), edgeRow("bc-1", "ddd.context-domain", "dom-1")],
      expectedMissingField: "ddd.context-domain",
    },
    {
      id: "svc-1",
      type: "service",
      field: "purpose",
      nodeVal: { status: "active", purpose: txt },
      extraMissing: [],
      extraValid: [nodeRow("sys-1", "software-system"), edgeRow("svc-1", "service-system", "sys-1")],
      expectedMissingField: "service-system",
    },
    {
      id: "team-1",
      type: "team",
      field: "summary",
      nodeVal: { status: "active", summary: txt },
      extraMissing: [],
      extraValid: [nodeRow("org-1", "organization"), edgeRow("team-1", "memberOf", "org-1")],
      expectedMissingField: "memberOf",
    },
    {
      id: "ms-1",
      type: "milestone",
      field: "criterion",
      nodeVal: { status: "active", criterion: txt },
      extraMissing: [],
      extraValid: [nodeRow("prod-1", "product"), edgeRow("ms-1", "milestone-product", "prod-1")],
      expectedMissingField: "milestone-product",
    },
    {
      id: "hyp-1",
      type: "hypothesis",
      field: "statement",
      nodeVal: { status: "active", statement: txt },
      extraMissing: [],
      extraValid: [nodeRow("goal-1", "goal"), edgeRow("hyp-1", "appliesTo", "goal-1")],
      expectedMissingField: "appliesTo",
    },
    {
      id: "req-1",
      type: "requirement",
      field: "statement",
      nodeVal: { status: "active", statement: txt },
      extraMissing: [],
      extraValid: [nodeRow("sys-1", "software-system"), edgeRow("req-1", "partOf", "sys-1")],
      expectedMissingField: "partOf",
    },
    {
      id: "us-1",
      type: "user-story",
      field: "asA",
      nodeVal: { status: "active", asA: txt },
      extraMissing: [],
      extraValid: [nodeRow("prod-1", "product"), edgeRow("us-1", "partOf", "prod-1")],
      expectedMissingField: "partOf",
    },
    {
      id: "def-1",
      type: "defect",
      field: "steps",
      nodeVal: { status: "active", steps: txt },
      extraMissing: [],
      extraValid: [nodeRow("prod-1", "product"), edgeRow("def-1", "affects", "prod-1")],
      expectedMissingField: "affects",
    },
    {
      id: "ki-1",
      type: "known-issue",
      field: "symptom",
      nodeVal: { status: "active", symptom: txt },
      extraMissing: [],
      extraValid: [nodeRow("sys-1", "software-system"), edgeRow("ki-1", "known-issue-scope", "sys-1")],
      expectedMissingField: "known-issue-scope",
    },
    {
      id: "rf-1",
      type: "review-finding",
      field: "description",
      nodeVal: { status: "active", description: txt },
      extraMissing: [],
      extraValid: [nodeRow("file-1", "file"), edgeRow("rf-1", "targets", "file-1")],
      expectedMissingField: "targets",
    },
    {
      id: "se-1",
      type: "state-event",
      field: "description",
      nodeVal: { status: "active", description: txt },
      // Transition exists, but lacks resolvable state-machine parent -> must fail!
      extraMissing: [nodeRow("tr-1", "transition"), edgeRow("tr-1", "transition-event", "se-1")],
      extraValid: [
        nodeRow("tr-1", "transition"),
        nodeRow("sm-1", "state-machine"),
        edgeRow("tr-1", "transition-machine", "sm-1"),
        edgeRow("tr-1", "transition-event", "se-1"),
      ],
      expectedMissingField: "transition-machine",
    },
    {
      id: "uj-1",
      type: "user-journey",
      field: "outcome",
      nodeVal: { status: "active", outcome: txt },
      // Draft use-case MUST NOT satisfy requirePublished!
      extraMissing: [
        nodeRow("prod-1", "product"),
        nodeRow("role-1", "role"),
        nodeRow("uc-1", "use-case", { status: "draft" }),
        edgeRow("uj-1", "partOf", "prod-1"),
        edgeRow("uj-1", "primaryActor", "role-1"),
        edgeRow("uj-1", "journey-use-case", "uc-1"),
      ],
      extraValid: [
        nodeRow("prod-1", "product"),
        nodeRow("role-1", "role"),
        nodeRow("uc-1", "use-case", { status: "active" }),
        edgeRow("uj-1", "partOf", "prod-1"),
        edgeRow("uj-1", "primaryActor", "role-1"),
        edgeRow("uj-1", "journey-use-case", "uc-1"),
      ],
      expectedMissingField: "journey-use-case",
    },
  ];

  for (const c of cases) {
    const target = nodeRow(c.id, c.type, c.nodeVal);
    const ground = await groundedRowsFor(c.id, c.field, txt);
    const badGaps = await validateReferences(
      memTx([target, ...ground, ...c.extraMissing]),
      [target],
      policy,
      agentScope,
    );
    assert.ok(
      badGaps.some((g) => g.code === "missing_relation" && g.field === c.expectedMissingField),
      `${c.type}: expected missing_relation on ${c.expectedMissingField}, got ${JSON.stringify(badGaps)}`,
    );
    const okGaps = await validateReferences(memTx([target, ...ground, ...c.extraValid]), [target], policy, agentScope);
    assert.deepEqual(okGaps, [], `${c.type}: expected no gaps, got ${JSON.stringify(okGaps)}`);
  }

  // rule requires both statement and rationale grounded
  const ruleNode = nodeRow("rule-1", "rule", { status: "active", statement: txt, rationale: txt });
  const ruleStmtGround = await groundedRowsFor("rule-1", "statement", txt);
  const ruleGapsMissing = await validateReferences(
    memTx([ruleNode, ...ruleStmtGround]),
    [ruleNode],
    policy,
    agentScope,
  );
  assert.ok(ruleGapsMissing.some((g) => g.field === "rationale" && g.code === "unverified_evidence"));
  const ruleRationaleGround = await groundedRowsFor("rule-1", "rationale", txt);
  const ruleGapsOk = await validateReferences(
    memTx([ruleNode, ...ruleStmtGround, ...ruleRationaleGround]),
    [ruleNode],
    policy,
    agentScope,
  );
  assert.deepEqual(ruleGapsOk, []);
  assert.deepEqual(
    await validateEvidence(
      memTx([ruleNode, ...ruleStmtGround, ...ruleRationaleGround]),
      agentScope,
      [ruleNode],
      false,
      policy,
    ),
    [],
  );
});

test("BodyRegion renders clickable groundable blocks purely from schema.grounding for non-pilot types (rule, service)", () => {
  const comps: Record<string, (props: Record<string, unknown>) => ReactElement | null> = {
    "ui.button": (props) => ButtonPlugin({ context: ctx as never, props: props as unknown as UiButtonProps }),
    "ui.disclosure": (props) =>
      DisclosurePlugin({ context: ctx as never, props: props as unknown as UiDisclosureProps }),
    "ui.inline-content": (props) => createElement("p", null, String(props["source"] ?? "")),
  };
  const ctx = {
    instanceId: "test",
    componentId: "page.object",
    hasReactComponent: (name: string) => Object.hasOwn(comps, name),
    component: (name: string) => comps[name] ?? (() => null),
    operations: [],
    signal: new AbortController().signal,
  } as unknown as UiComponentContext;

  for (const [owner, kind, field, value, grounding] of [
    ["rule", "arch.rule", "rationale", "Because invariants matter", ruleSchema.grounding],
    ["service", "code.service", "purpose", "Serves billing API", serviceSchema.grounding],
  ] as const) {
    const model = {
      ref: { entityKind: kind, id: `${owner}-1` },
      revision: 1,
      schema: {
        entityType: owner,
        kind,
        titleField: "name",
        fieldRules: [],
        bodyFields: [],
        acceptsBlocks: false,
        grounding,
      },
      title: owner,
      properties: {},
      body: [{ kind: "value", id: field, format: "markdown", value }],
    } as unknown as UiObjectModel;
    const html = renderToStaticMarkup(
      createElement(BodyRegion, {
        context: ctx,
        model,
        binding: { owner, collection: { locales: {} } } as unknown as UiObjectBinding,
        onFragment: () => {},
      }),
    );
    assert.ok(html.includes(`data-groundable-field="${field}"`), `${owner}: expected data-groundable-field=${field}`);
  }
});
