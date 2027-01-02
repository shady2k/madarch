import { z } from "zod";
import { fixtureComponent, fixtureProps, fixtureUiContext } from "../test-support/ui-fixture-component.ts";
import { graphOperation } from "../packages/contracts/graph/src/operations.ts";
import { graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import assert from "node:assert/strict";
import { schema as userJourneySchema } from "../plugins/entity/user-journey/src/schema.ts";
import { installLocalization } from "../packages/contracts/i18n/src/index.ts";
import { test } from "bun:test";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Audit } from "../packages/contracts/audit/src/index.ts";
import type { GraphTransaction, Justification, Scope } from "../packages/contracts/graph/src/index.ts";
import type {
  JsonObject,
  UiAlertProps,
  UiBadgeProps,
  UiInlineContentProps,
  UiComponentContext,
  UiObjectBinding,
  UiObjectModel,
} from "../packages/contracts/ui/src/index.ts";
import { resolveGroundingPolicy } from "../packages/entity-runtime/src/grounding.ts";
import {
  authorizedOwner,
  isAutomationScope,
  validateEvidence,
  validateReferences,
  verifiedGroundBinding,
  verifiedGroundDigest,
  type NodeWritePolicy,
} from "../plugins/data/graph/src/evidence.ts";
import {
  collectGroundingInvalidations,
  extractDeclaredFragments,
  fragmentTextDigest,
  sha256Hex,
  verifySourceForApproval,
  verifySourceRow,
} from "../plugins/data/graph/src/grounding.ts";
import { details as statementDetails } from "../plugins/entity/statement/src/sources.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
import { graph } from "../packages/contracts/graph/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { schema as personaSchema } from "../plugins/entity/persona/src/schema.ts";
import { schema as roleSchema } from "../plugins/entity/role/src/schema.ts";
import { schema as useCaseSchema } from "../plugins/entity/use-case/src/schema.ts";
import { Confirmation } from "../plugins/page/object/src/confirmation.tsx";
import { FragmentInspector } from "../plugins/page/object/src/fragment-inspector.tsx";
import { BodyRegion } from "../plugins/page/object/src/regions.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import DisclosurePlugin from "../plugins/ui/disclosure/src/browser.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";

const EPOCH = "2026-01-01T00:00:00.000Z";
const nodeRow = (id: string, value: GraphRow, extra: GraphRow = {}): Justification => ({
  id: `node:${id}`,
  validFrom: EPOCH,
  fact: { kind: "node", ...extra, value: { id, ...value } },
});
const edgeRow = (fromId: string, relationType: string, toId: string, extra: GraphRow = {}): Justification => ({
  id: `edge:${fromId}:${relationType}:${toId}`,
  validFrom: EPOCH,
  fact: {
    kind: "edge",
    value: { id: `${fromId}:${relationType}:${toId}`, fromId, toId, relationType, active: true, ...extra },
  },
});

function memTx(initial: readonly Justification[]): GraphTransaction {
  const map = new Map(initial.map((r) => [r.id, r]));
  return {
    getByIds: (ids) => Promise.resolve(ids.flatMap((id) => (map.has(id) ? [map.get(id)!] : []))),
    liveEdges: (endpoint) =>
      Promise.resolve(
        [...map.values()].filter((r) => {
          if (r.revokedAt) return false;
          const fact = r.fact as { kind?: string; value?: { fromId?: string; toId?: string; active?: boolean } };
          return (
            fact.kind === "edge" &&
            fact.value?.active !== false &&
            (fact.value?.fromId === endpoint || fact.value?.toId === endpoint)
          );
        }),
      ),
    receipt: () => Promise.resolve(undefined),
    upsert: (rows) => {
      for (const r of rows) map.set(r.id, r);
      return Promise.resolve();
    },
    record: () => Promise.resolve(),
  };
}

const makeScope = (audit: Audit): Scope => ({ graphId: "ws", subject: audit.actor.id, revision: "1", audit });

const ownerAudit: Audit = {
  actor: { kind: "user", id: "owner-1", name: "Owner" },
  via: "web",
  effectivePrincipal: {
    id: "owner-1",
    revision: "1",
    scope: { permissions: ["workspace.owner", "role.write", "use-case.write"] },
  },
};

const delegatedPairingAudit: Audit = {
  actor: { kind: "user", id: "owner-1", name: "Owner" },
  via: "web",
  issuedBy: "owner-1",
  effectivePrincipal: { id: "owner-1", revision: "1", scope: { permissions: ["workspace.owner"] } },
};

const fillRunAudit: Audit = {
  actor: { kind: "user", id: "owner-1", name: "Owner" },
  via: "web",
  runId: "fill-run-1",
  effectivePrincipal: { id: "owner-1", revision: "1", scope: { permissions: ["workspace.owner"] } },
};

const agentAudit: Audit = {
  actor: { kind: "agent", id: "agent-1", name: "Agent" },
  via: "mcp",
  effectivePrincipal: { id: "agent-1", revision: "1", scope: { permissions: ["role.write", "use-case.write"] } },
};

const policy: NodeWritePolicy = (node) => {
  const schema = node.entityType === "role" ? roleSchema : node.entityType === "use-case" ? useCaseSchema : undefined;
  const g = resolveGroundingPolicy(schema, node);
  return {
    ...g,
    registeredTarget: (type) =>
      ["role", "persona", "software-system", "organization", "product"].includes(String(type)),
  };
};

test("server principal fails closed for missing audit and local system actor", () => {
  const localSystemAudit: Audit = {
    actor: { kind: "system", id: "local", name: "Local owner" },
    via: "web",
    effectivePrincipal: { id: "local", revision: "1", scope: { permissions: ["workspace.owner"] } },
  };
  assert.equal(isAutomationScope(makeScope(ownerAudit)), false);
  assert.equal(authorizedOwner(makeScope(ownerAudit)), true);

  // Missing audit MUST be fail-closed (treated as automation, never human owner)
  const noAudit: Scope = { graphId: "ws", subject: "owner-1", revision: "1" };
  assert.equal(isAutomationScope(noAudit), true);
  assert.equal(authorizedOwner(noAudit), false);

  for (const audit of [delegatedPairingAudit, fillRunAudit, agentAudit, localSystemAudit]) {
    const sc = makeScope(audit);
    assert.equal(isAutomationScope(sc), true);
    assert.equal(authorizedOwner(sc), false);
  }
});

test("only declared configuration nodes bypass evidence for internal system writes", async () => {
  const system: Audit = { ...ownerAudit, via: "system", actor: { ...ownerAudit.actor, kind: "system" } };
  const config = nodeRow("config", { entityType: "fixture-config" });
  const domain = nodeRow("domain", { entityType: "fixture-domain", systemConfig: true });
  const rule: NodeWritePolicy = (value) => {
    const base = policy(value);
    return base && { ...base, systemConfig: value.entityType === "fixture-config" };
  };
  assert.deepEqual(await validateEvidence(memTx([]), makeScope(system), [config], false, rule), []);
  for (const audit of [system, agentAudit, { ...ownerAudit, via: "cli" }, { ...ownerAudit, via: "mcp" }] as const) {
    const gaps = await validateEvidence(memTx([]), makeScope(audit), [domain], false, rule);
    assert.equal(gaps[0]?.code, "unverified_evidence");
  }
  const delegated = { ...system, issuedBy: "delegate" };
  for (const audit of [delegated, agentAudit]) {
    const gaps = await validateEvidence(memTx([]), makeScope(audit), [config], false, rule);
    assert.equal(gaps[0]?.code, "unverified_evidence");
  }
});

test("non-string evidence IDs are rejected without a graph lookup", async () => {
  const keys: string[] = [];
  const tx: GraphTransaction = {
    ...memTx([]),
    getByIds: (ids) => {
      keys.push(...ids);
      return Promise.resolve([]);
    },
  };
  const rows = [42, "", "missing"].map((evidence, index) =>
    nodeRow(`role-${String(index)}`, { entityType: "role", fillMode: "agent", evidence }),
  );
  const gaps = await validateEvidence(tx, makeScope(agentAudit), rows, false);
  assert.deepEqual(
    gaps.map(({ entityId }) => entityId),
    rows.map(({ id }) => id),
  );
  assert.deepEqual(keys, ["node:missing"]);
});

test("deferred statements require a string ID matching the stored row key", async () => {
  const statement = { entityType: "statement", authorKind: "agent", acceptance: "proposed" };
  const rows = [
    nodeRow("valid", statement),
    nodeRow("42", { ...statement, id: 42 }),
    nodeRow("mismatched", { ...statement, id: "other" }),
  ];
  const gaps = await validateEvidence(memTx([]), makeScope(agentAudit), rows, true);
  assert.deepEqual(
    gaps.map(({ code, entityId }) => [code, entityId]),
    [
      ["unverified_evidence", "node:42"],
      ["unverified_evidence", "node:mismatched"],
    ],
  );
});

test("declared fragment lists preserve IDs and positions in arrays and JSON", () => {
  const items = [null, "Read", { id: "review", label: "Review", note: "With owner" }];
  for (const list of [items, JSON.stringify(items)]) {
    const fragments = extractDeclaredFragments({ steps: list, responsibilities: list }, [
      { field: "steps", kind: "step-list" },
      { field: "responsibilities", kind: "text-list" },
    ]);
    assert.deepEqual(
      fragments.map(({ field, id, text }) => [field, id, text]),
      [
        ["steps", "item-0", ""],
        ["steps", "item-1", ""],
        ["steps", "review", "Review — With owner"],
        ["responsibilities", "item-1", "Read"],
        ["responsibilities", "review", "Review"],
      ],
    );
  }
});

test("user-journey declares exact primaryActor targeting role and persona", () => {
  assert.ok(userJourneySchema.relations.exact.some((e) => e.relation === "primaryActor" && e.to === "role"));
  assert.ok(userJourneySchema.relations.exact.some((e) => e.relation === "primaryActor" && e.to === "persona"));
  assert.ok(roleSchema.relations.in.includes("primaryActor"));
  assert.ok(personaSchema.relations.in.includes("primaryActor"));
});

test("rejects bare evidence without has-statement and detects stale fragmentDigest", async () => {
  const readmeText = "Editors review and publish workspace cards.";
  const srcDigest = await sha256Hex(readmeText);
  const ev = { source: "repo", path: "README.md", commitSha: "abc1234", lineStart: 1, lineEnd: 1 };
  const summaryText = "Reviews and publishes cards";
  const wrongDigest = await fragmentTextDigest("Old different summary text");
  const goodDigest = await fragmentTextDigest(summaryText);

  const src = nodeRow("doc-1", {
    entityType: "document",
    fillMode: "deterministic",
    content: readmeText,
    evidence: ev,
  });
  const stmtBare = nodeRow("st-bare", {
    entityType: "statement",
    authorKind: "agent",
    acceptance: "proposed",
    freshness: "fresh",
  });
  const groundBare = edgeRow("st-bare", "grounded-in", "doc-1", { evidence: { ...ev, digest: srcDigest } });
  const roleBare = nodeRow("role-1", {
    entityType: "role",
    name: "Editor",
    summary: summaryText,
    status: "draft",
    evidence: "st-bare",
  });

  // Bare evidence without has-statement rejected for agent even in draft
  const bareGaps = await validateReferences(
    memTx([src, stmtBare, groundBare, roleBare]),
    [roleBare],
    policy,
    makeScope(agentAudit),
  );
  assert.equal(bareGaps[0]?.code, "unverified_evidence");

  // Same fragmentId with wrong digest rejected as stale_fragment_digest
  const stmtStale = nodeRow("st-stale", {
    entityType: "statement",
    authorKind: "agent",
    acceptance: "proposed",
    freshness: "fresh",
    fragmentField: "summary",
    fragmentId: "summary",
    fragmentDigest: wrongDigest,
  });
  const groundStale = edgeRow("st-stale", "grounded-in", "doc-1", { evidence: { ...ev, digest: srcDigest } });
  const hasStale = edgeRow("role-1", "has-statement", "st-stale");
  const staleGaps = await validateReferences(
    memTx([src, stmtStale, groundStale, hasStale, roleBare]),
    [roleBare],
    policy,
    makeScope(agentAudit),
  );
  assert.equal(staleGaps[0]?.code, "stale_fragment_digest");

  // Interactive human draft WITHOUT grounds is allowed, active is rejected
  assert.deepEqual(await validateReferences(memTx([roleBare]), [roleBare], policy, makeScope(ownerAudit)), []);
  const roleActive = nodeRow("role-1", { entityType: "role", name: "Editor", summary: summaryText, status: "active" });
  assert.equal(
    (await validateReferences(memTx([roleActive]), [roleActive], policy, makeScope(ownerAudit)))[0]?.code,
    "unverified_evidence",
  );

  // Valid has-statement + fresh README grounded-in lets AI publish active role
  const stmtOk = nodeRow("st-ok", {
    entityType: "statement",
    authorKind: "agent",
    acceptance: "proposed",
    freshness: "fresh",
    fragmentField: "summary",
    fragmentId: "summary",
    fragmentDigest: goodDigest,
  });
  const groundOk = edgeRow("st-ok", "grounded-in", "doc-1", { evidence: { ...ev, digest: srcDigest } });
  const hasOk = edgeRow("role-1", "has-statement", "st-ok");
  const okTx = memTx([src, stmtOk, groundOk, hasOk, roleActive]);
  assert.deepEqual(await validateReferences(okTx, [roleActive], policy, makeScope(agentAudit)), []);
  assert.deepEqual(await validateEvidence(okTx, makeScope(agentAudit), [roleActive], false, policy), []);
  assert.ok(await verifiedGroundDigest(okTx, [src, stmtOk, groundOk], "st-ok", Date.now()));
});

test("rejects self-signed external source for AI auto-pass; allows human-approved external and accepted ADR", async () => {
  const quote = "Users must confirm deletions interactively.";
  const quoteDigest = await fragmentTextDigest(quote);
  const summaryText = "Confirms deletions";
  const summaryDigest = await fragmentTextDigest(summaryText);
  const extNode = nodeRow("ext-1", { entityType: "research", title: "OWASP" });
  const nonExtNode = nodeRow("svc-1", { entityType: "service", title: "Internal" });
  const extStmt = nodeRow("st-ext", {
    entityType: "statement",
    version: 1,
    text: summaryText,
    authorKind: "agent",
    acceptance: "proposed",
    freshness: "fresh",
    fragmentField: "summary",
    fragmentId: "summary",
    fragmentDigest: summaryDigest,
  });
  const extGround = edgeRow("st-ext", "grounded-in", "ext-1", {
    evidence: { sourceKind: "external", url: "https://example.org/spec", quote, digest: quoteDigest },
  });
  const spoofGround = edgeRow("st-ext", "grounded-in", "svc-1", {
    evidence: { sourceKind: "external", url: "https://example.org/spec", quote, digest: quoteDigest },
  });
  const role = nodeRow("r-ext", { entityType: "role", name: "Guard", summary: summaryText, status: "active" });
  const hasExt = edgeRow("r-ext", "has-statement", "st-ext");

  // AI auto-pass MUST reject self-signed external URL+quote (both on research and spoofed non-external node)
  assert.equal(
    (
      await validateReferences(
        memTx([extNode, extStmt, extGround, hasExt, role]),
        [role],
        policy,
        makeScope(agentAudit),
      )
    )[0]?.code,
    "unverified_evidence",
  );
  assert.equal(
    (
      await validateReferences(
        memTx([nonExtNode, extStmt, spoofGround, hasExt, role]),
        [role],
        policy,
        makeScope(agentAudit),
      )
    )[0]?.code,
    "unverified_evidence",
  );

  // Explicit human approval on valid external node succeeds
  const extBinding = await verifiedGroundBinding(
    memTx([extNode, extStmt, extGround]),
    [extNode, extStmt, extGround],
    "st-ext",
    Date.now(),
    true,
  );
  assert.ok(extBinding);
  assert.equal(extBinding.kind, "external");
  assert.equal(
    await verifiedGroundBinding(
      memTx([nonExtNode, extStmt, spoofGround]),
      [nonExtNode, extStmt, spoofGround],
      "st-ext",
      Date.now(),
      true,
    ),
    undefined,
  );

  const extApprovedStmt = nodeRow(
    "st-ext",
    {
      entityType: "statement",
      version: 1,
      text: summaryText,
      authorKind: "agent",
      acceptance: "accepted",
      freshness: "fresh",
      fragmentField: "summary",
      fragmentId: "summary",
      fragmentDigest: summaryDigest,
    },
    {
      ownerApproval: {
        version: 1,
        textDigest: summaryDigest,
        sourceId: "ext-1",
        sourceKind: "external",
        sourceLocator: extBinding.sourceLocator,
        sourceDigest: extBinding.sourceDigest,
        entityId: "r-ext",
        fragmentField: "summary",
        fragmentId: "summary",
        fragmentDigest: summaryDigest,
      },
    },
  );
  assert.deepEqual(
    await validateReferences(
      memTx([extNode, extApprovedStmt, extGround, hasExt, role]),
      [role],
      policy,
      makeScope(agentAudit),
    ),
    [],
  );

  // Accepted statement WITHOUT live grounded-in MUST fail (no version short-circuit!)
  assert.equal(
    (
      await validateReferences(memTx([extNode, extApprovedStmt, hasExt, role]), [role], policy, makeScope(agentAudit))
    )[0]?.code,
    "unverified_evidence",
  );

  // Cross-card reuse of an approval stamped for another entityId MUST fail
  const otherRole = nodeRow("r-other", { entityType: "role", name: "Other", summary: summaryText, status: "active" });
  const otherHas = edgeRow("r-other", "has-statement", "st-ext");
  assert.equal(
    (
      await validateReferences(
        memTx([extNode, extApprovedStmt, extGround, otherHas, otherRole]),
        [otherRole],
        policy,
        makeScope(agentAudit),
      )
    )[0]?.code,
    "unverified_evidence",
  );

  // Accepted ADR with server-stamped ownerApproval matching its own textDigest
  const adrDigest = await fragmentTextDigest("Use CODEOWNERS");
  const adrNode = nodeRow(
    "adr-1",
    { entityType: "adr", title: "Use CODEOWNERS", status: "accepted", version: 2 },
    { ownerApproval: { version: 2, textDigest: adrDigest, sourceDigest: adrDigest } },
  );
  const adrStmt = nodeRow("st-adr", {
    entityType: "statement",
    authorKind: "agent",
    acceptance: "proposed",
    freshness: "fresh",
    fragmentField: "summary",
    fragmentId: "summary",
    fragmentDigest: await fragmentTextDigest("Follows ADR"),
  });
  const adrGround = edgeRow("st-adr", "grounded-in", "adr-1", { evidence: { sourceKind: "decision" } });
  const roleAdr = nodeRow("r-adr", { entityType: "role", name: "Owner", summary: "Follows ADR", status: "active" });
  const hasAdr = edgeRow("r-adr", "has-statement", "st-adr");
  assert.deepEqual(
    await validateReferences(
      memTx([adrNode, adrStmt, adrGround, hasAdr, roleAdr]),
      [roleAdr],
      policy,
      makeScope(agentAudit),
    ),
    [],
  );

  // Changing ADR status away from accepted immediately breaks grounding
  const supersededAdr = nodeRow(
    "adr-1",
    { entityType: "adr", title: "Use CODEOWNERS", status: "superseded", version: 2 },
    { ownerApproval: { version: 2, textDigest: adrDigest, sourceDigest: adrDigest } },
  );
  assert.equal(
    (
      await validateReferences(
        memTx([supersededAdr, adrStmt, adrGround, hasAdr, roleAdr]),
        [roleAdr],
        policy,
        makeScope(agentAudit),
      )
    )[0]?.code,
    "unverified_evidence",
  );
});

test("invalidates approval when source content, ADR status, or live grounded-in evidence changes", async () => {
  const srcV1 = nodeRow("doc-1", { entityType: "document", fillMode: "deterministic", content: "v1" });
  const srcV2 = nodeRow("doc-1", { entityType: "document", fillMode: "deterministic", content: "v2 edited" });
  const stmt = nodeRow(
    "st-1",
    {
      entityType: "statement",
      version: 1,
      text: "Claim",
      acceptance: "accepted",
      freshness: "fresh",
      fragmentField: "summary",
      fragmentId: "summary",
    },
    { ownerApproval: { version: 1 } },
  );
  const card = nodeRow("role-1", {
    entityType: "role",
    version: 1,
    name: "Editor",
    status: "active",
    summary: "Claim",
  });
  const groundV1 = edgeRow("st-1", "grounded-in", "doc-1", { evidence: { digest: "a".repeat(64) } });
  const groundV2 = edgeRow("st-1", "grounded-in", "doc-1", { evidence: { digest: "b".repeat(64) } });
  const has = edgeRow("role-1", "has-statement", "st-1");

  const srcInv = await collectGroundingInvalidations(
    memTx([srcV2, stmt, card, groundV1, has]),
    [srcV2],
    new Map([[srcV1.id, srcV1]]),
    policy,
    Date.now(),
  );
  assert.equal(
    (srcInv.find((r) => r.id === "node:st-1")?.fact as { value?: { acceptance?: string } })?.value?.acceptance,
    "needs-review",
  );
  assert.equal(
    (srcInv.find((r) => r.id === "node:role-1")?.fact as { value?: { status?: string } })?.value?.status,
    "needs-review",
  );

  // Replacing evidence on live grounded-in edge invalidates statement and card
  const edgeInv = await collectGroundingInvalidations(
    memTx([srcV1, stmt, card, groundV2, has]),
    [groundV2],
    new Map([[groundV1.id, groundV1]]),
    policy,
    Date.now(),
  );
  assert.equal(
    (edgeInv.find((r) => r.id === "node:st-1")?.fact as { value?: { staleReason?: string } })?.value?.staleReason,
    "grounding_changed",
  );
  assert.equal(
    (edgeInv.find((r) => r.id === "node:role-1")?.fact as { value?: { status?: string } })?.value?.status,
    "needs-review",
  );
});

test("human owner can approve saved agent-authored proposed statement without overwriting authorship", async () => {
  const plugins = [createMemoryGraphStorage(), createGraph(undefined, policy)];
  const grants = Object.fromEntries(
    plugins.map(({ manifest: m }) => [m.id, { read: m.requires, provide: m.provides }]),
  );
  const kernel = createKernel({ plugins, grants });
  await kernel.start();
  try {
    await kernel.use(graph, async (g) => {
      const text = "Editors publish verified cards.";
      const srcDigest = await sha256Hex(text);
      const ev = { source: "repo", path: "README.md", commitSha: "abc1234", lineStart: 1, lineEnd: 1 };
      const sumDigest = await fragmentTextDigest(text);
      const sig = new AbortController().signal;

      // Seed deterministic source via owner scope
      const seed = await g.apply(
        makeScope(ownerAudit),
        "seed-1",
        [
          {
            kind: "node",
            value: { id: "doc-1", entityType: "document", fillMode: "deterministic", content: text, evidence: ev },
          },
          {
            kind: "node",
            value: {
              id: "role-1",
              entityType: "role",
              version: 1,
              name: "Editor",
              summary: text,
              status: "draft",
            },
          },
        ],
        sig,
      );
      assert.equal(seed.outcome, "committed");

      // Agent saves proposed statement grounded in doc-1
      const proposed = await g.apply(
        makeScope(agentAudit),
        "agent-1",
        [
          {
            kind: "node",
            value: {
              id: "st-agent",
              entityType: "statement",
              version: 1,
              text,
              author: "agent-1",
              authorKind: "agent",
              fillMode: "agent",
              acceptance: "proposed",
              freshness: "fresh",
              fragmentField: "summary",
              fragmentId: "summary",
              fragmentDigest: sumDigest,
            },
          },
          {
            kind: "edge",
            value: {
              id: "e-ground",
              fromId: "st-agent",
              toId: "doc-1",
              relationType: "grounded-in",
              active: true,
              evidence: { ...ev, digest: srcDigest },
            },
          },
          {
            kind: "edge",
            value: {
              id: "e-has",
              fromId: "role-1",
              toId: "st-agent",
              relationType: "has-statement",
              active: true,
              evidence: "st-agent",
            },
          },
        ],
        sig,
      );
      assert.equal(proposed.outcome, "committed", JSON.stringify(proposed));

      // Local system actor CANNOT approve
      const localSystemAudit: Audit = {
        actor: { kind: "system", id: "local", name: "Local owner" },
        via: "web",
        effectivePrincipal: { id: "local", revision: "1", scope: { permissions: ["workspace.owner"] } },
      };
      const sysTry = await g.apply(
        makeScope(localSystemAudit),
        "approve-sys",
        [
          {
            kind: "node",
            value: {
              id: "st-agent",
              entityType: "statement",
              version: 2,
              text,
              author: "agent-1",
              authorKind: "agent",
              fillMode: "agent",
              acceptance: "accepted",
              freshness: "fresh",
              fragmentField: "summary",
              fragmentId: "summary",
              fragmentDigest: sumDigest,
            },
          },
        ],
        sig,
        { id: "st-agent", expectedVersion: 1, observedVersion: 1, patch: { acceptance: "accepted" } },
      );
      assert.equal(sysTry.outcome, "rolled_back");

      // Interactive human owner approves WITHOUT overwriting authorKind/fillMode (with exact expectedApproval pair)
      const approved = await g.apply(
        makeScope(ownerAudit),
        "approve-owner",
        [
          {
            kind: "node",
            value: {
              id: "st-agent",
              entityType: "statement",
              version: 2,
              text,
              author: "agent-1",
              authorKind: "agent",
              fillMode: "agent",
              acceptance: "accepted",
              freshness: "fresh",
              fragmentField: "summary",
              fragmentId: "summary",
              fragmentDigest: sumDigest,
            },
          },
        ],
        sig,
        {
          id: "st-agent",
          expectedVersion: 1,
          observedVersion: 1,
          patch: { acceptance: "accepted" },
          expectedApproval: {
            entityId: "role-1",
            fragmentField: "summary",
            fragmentId: "summary",
            fragmentDigest: sumDigest,
            sourceId: "doc-1",
            sourceLocator: `file:${ev.source}|${ev.path}|${ev.commitSha}|${String(ev.lineStart)}-${String(ev.lineEnd)}`,
            sourceDigest: srcDigest,
            statementVersion: 1,
          },
        },
      );
      assert.equal(approved.outcome, "committed");

      const page = await g.read(makeScope(ownerAudit), { ids: ["node:st-agent"], includeJustifications: true }, sig);
      const { fact } = z.object({ fact: z.object({ value: graphRow, ownerApproval: graphRow }) }).parse(page.items[0]);
      assert.equal(fact.value.authorKind, "agent");
      assert.equal(fact.value.fillMode, "agent");
      assert.equal(fact.value.acceptance, "accepted");
      assert.equal(fact.ownerApproval.entityId, "role-1");
      assert.equal(fact.ownerApproval.sourceId, "doc-1");
      assert.equal(fact.ownerApproval.sourceDigest, srcDigest);
      assert.equal(fact.ownerApproval.fragmentDigest, sumDigest);
    });
  } finally {
    await kernel.stop();
  }
});

test("revoking source or unlinking edge moves dependent statements and cards to needs-review", async () => {
  const src = nodeRow("doc-1", { entityType: "document", fillMode: "deterministic", content: "v1" });
  const stmt = nodeRow(
    "st-1",
    {
      entityType: "statement",
      version: 1,
      text: "Claim",
      acceptance: "accepted",
      freshness: "fresh",
      fragmentField: "summary",
      fragmentId: "summary",
    },
    { ownerApproval: { version: 1 } },
  );
  const card = nodeRow("role-1", {
    entityType: "role",
    version: 1,
    name: "Editor",
    status: "active",
    summary: "Claim",
  });
  const ground = edgeRow("st-1", "grounded-in", "doc-1");
  const has = edgeRow("role-1", "has-statement", "st-1");

  const revokedSrc: Justification = { ...src, revokedAt: "2026-02-01T00:00:00.000Z" };
  const tx = memTx([revokedSrc, stmt, card, ground, has]);
  const invalidated = await collectGroundingInvalidations(
    tx,
    [revokedSrc],
    new Map([[src.id, src]]),
    policy,
    Date.now(),
  );
  const nextStmt = invalidated.find((r) => r.id === "node:st-1");
  const nextCard = invalidated.find((r) => r.id === "node:role-1");
  assert.equal(
    (nextStmt?.fact as { value?: { acceptance?: string; freshness?: string } })?.value?.acceptance,
    "needs-review",
  );
  assert.equal((nextStmt?.fact as { value?: { freshness?: string } })?.value?.freshness, "stale");
  assert.equal(graphRow.optional().parse(nextStmt?.fact)?.ownerApproval, undefined);
  assert.equal((nextCard?.fact as { value?: { status?: string } })?.value?.status, "needs-review");

  // Unlinking has-statement moves active card to needs-review
  const unlinkedHas: Justification = { ...has, revokedAt: "2026-02-01T00:00:00.000Z" };
  const unlinkInv = await collectGroundingInvalidations(
    memTx([src, stmt, card, ground, unlinkedHas]),
    [unlinkedHas],
    new Map([[has.id, has]]),
    policy,
    Date.now(),
  );
  assert.equal(
    (unlinkInv.find((r) => r.id === "node:role-1")?.fact as { value?: { status?: string } })?.value?.status,
    "needs-review",
  );
});

const components = {
  "ui.page-header": fixtureComponent(PageHeaderPlugin),
  "ui.disclosure": fixtureComponent(DisclosurePlugin),
  "ui.button": fixtureComponent(ButtonPlugin),
  "ui.badge": fixtureProps<UiBadgeProps>((props) =>
    createElement("span", { "data-badge": props.variant ?? "" }, props.children),
  ),
  "ui.inline-content": fixtureProps<UiInlineContentProps>((props) => createElement("p", null, props.source)),
  "ui.alert": fixtureProps<UiAlertProps>((props) =>
    createElement("div", { "data-alert": props.variant ?? "" }, props.children),
  ),
  "ui.file-card": fixtureProps<{ path?: string; content?: string }>((props) =>
    createElement("pre", { "data-file-card": props.path ?? "" }, props.content ?? ""),
  ),
  "ui.stack": fixtureProps<{ children?: ReactNode }>((props) => createElement("div", null, props.children)),
};

function uiCtx(canApprove = true): UiComponentContext {
  return fixtureUiContext(
    components,
    {
      instanceId: "test",
      componentId: "page.object",
      operations: canApprove
        ? [{ name: graphOperation.write.name, owner: "graph-operations", description: "Write graph" }]
        : [],
    },
    () => null,
  );
}

const roleDetail = { operation: "role.get", inputField: "id", idField: "id" };
const roleBinding: UiObjectBinding = {
  owner: "role",
  entityKind: "org.role",
  entityType: "role",
  listOperation: "role.list",
  detail: roleDetail,
  canUpdate: false,
  collection: {
    label: "Роли",
    space: "Organization",
    columns: ["name"],
    detail: roleDetail,
    locales: { ru: { "field-summary": "Краткое описание", "field-responsibilities": "Обязанности" } },
  },
};
const roleModel: UiObjectModel = {
  ref: { entityKind: "org.role", id: "role-1" },
  owner: "role",
  revision: 1,
  title: "Владелец пространства",
  schema: {
    entityType: "role",
    kind: "org.role",
    titleField: "name",
    fieldRules: {},
    bodyFields: [],
    acceptsBlocks: true,
  },
  properties: {},
  body: [],
  relations: [],
};

test("FragmentInspector renders all 4 RU states and hides Confirm when ungrounded", () => {
  installLocalization({
    language: () => "ru",
    languages: () => ["ru", "en"],
    select: () => {},
    subscribe: () => () => {},
    translate: (_ns, dicts, key, params) => {
      const tpl = dicts.ru?.[key] ?? dicts.en?.[key] ?? key;
      return params ? Object.entries(params).reduce((acc, [k, v]) => acc.replaceAll(`{{${k}}}`, String(v)), tpl) : tpl;
    },
  });
  try {
    const render = (
      fragmentStatements: readonly JsonObject[],
      address = { field: "summary", fragmentId: "summary", text: "Управляет пространством" },
    ) =>
      renderToStaticMarkup(
        createElement(FragmentInspector, {
          context: uiCtx(true),
          model: { ...roleModel, fragmentStatements },
          address,
          onBack: () => {},
        }),
      );

    // 1. ungrounded — hides Confirm button
    const ungrounded = render([]);
    assert.ok(ungrounded.includes("Нет основания"));
    assert.ok(!ungrounded.includes("Подтвердить"));

    const dFrag = "a".repeat(64);
    const dSrc = "b".repeat(64);
    const dSrc2 = "c".repeat(64);
    // 2. grounded — exact wording + Confirm button + external link
    const grounded = render([
      {
        statement: {
          id: "s1",
          version: 1,
          fragmentField: "summary",
          fragmentId: "summary",
          fragmentDigest: dFrag,
          acceptance: "proposed",
          freshness: "fresh",
        },
        grounds: [
          {
            toId: "ext-1",
            resolvedKind: "external",
            resolvedEvidence: { url: "https://example.org/doc", quote: "Цитата источника" },
            evidence: { url: "https://example.org/doc", quote: "Цитата источника" },
            approvalBinding: {
              sourceId: "ext-1",
              sourceLocator: "external:https://example.org/doc",
              sourceDigest: dSrc,
            },
          },
        ],
        references: [],
      },
    ]);
    assert.ok(grounded.includes("Подтверждено источником · не проверено человеком"));
    assert.ok(grounded.includes("Подтвердить"));
    assert.ok(grounded.includes("https://example.org/doc"));
    assert.ok(grounded.includes("Цитата источника"));

    // 3. verified — hides Confirm button (requires strict matching ownerApprovalBinding)
    const verified = render([
      {
        statement: {
          id: "s2",
          version: 2,
          fragmentField: "summary",
          fragmentId: "summary",
          fragmentDigest: dFrag,
          acceptance: "accepted",
          ownerApproved: true,
          ownerApprovalBinding: {
            entityId: "role-1",
            fragmentField: "summary",
            fragmentId: "summary",
            fragmentDigest: dFrag,
            sourceId: "doc-1",
            sourceLocator: "file:repo|README.md|abc1234|1-1",
            sourceDigest: dSrc,
          },
          freshness: "fresh",
        },
        grounds: [
          {
            toId: "doc-1",
            resolvedKind: "file",
            resolvedEvidence: { source: "repo", path: "README.md", lineStart: 1, lineEnd: 1, commitSha: "abc1234" },
            evidence: { path: "README.md", lineStart: 1, commitSha: "abc1234" },
            approvalBinding: {
              sourceId: "doc-1",
              sourceLocator: "file:repo|README.md|abc1234|1-1",
              sourceDigest: dSrc,
            },
          },
        ],
        references: [],
      },
    ]);
    // 3b. verified WITHOUT entityId in ownerApprovalBinding MUST NOT show verified
    const missingEntity = render([
      {
        statement: {
          id: "s2b",
          version: 2,
          fragmentField: "summary",
          fragmentId: "summary",
          fragmentDigest: dFrag,
          acceptance: "accepted",
          ownerApproved: true,
          ownerApprovalBinding: {
            fragmentField: "summary",
            fragmentId: "summary",
            fragmentDigest: dFrag,
            sourceId: "doc-1",
            sourceLocator: "file:repo|README.md|abc1234|1-1",
            sourceDigest: dSrc,
          },
          freshness: "fresh",
        },
        grounds: [
          {
            toId: "doc-1",
            resolvedKind: "file",
            resolvedEvidence: { source: "repo", path: "README.md", lineStart: 1, lineEnd: 1, commitSha: "abc1234" },
            evidence: { path: "README.md", lineStart: 1, commitSha: "abc1234" },
            approvalBinding: {
              sourceId: "doc-1",
              sourceLocator: "file:repo|README.md|abc1234|1-1",
              sourceDigest: dSrc,
            },
          },
        ],
        references: [],
      },
    ]);
    assert.ok(!missingEntity.includes("Проверено человеком"));
    // 3c. multi-source grounded statement renders one Confirm button per verifiable source
    const multiSource = render([
      {
        statement: {
          id: "s2c",
          version: 1,
          fragmentField: "summary",
          fragmentId: "summary",
          fragmentDigest: dFrag,
          acceptance: "proposed",
          freshness: "fresh",
        },
        grounds: [
          {
            toId: "doc-1",
            resolvedKind: "file",
            resolvedEvidence: { source: "repo", path: "README.md", lineStart: 1, lineEnd: 1, commitSha: "abc1234" },
            evidence: { path: "README.md", lineStart: 1, commitSha: "abc1234" },
            approvalBinding: {
              sourceId: "doc-1",
              sourceLocator: "file:repo|README.md|abc1234|1-1",
              sourceDigest: dSrc,
            },
          },
          {
            toId: "doc-2",
            resolvedKind: "file",
            resolvedEvidence: { source: "repo", path: "docs/a.md", lineStart: 1, lineEnd: 1, commitSha: "abc1234" },
            evidence: { path: "docs/a.md", lineStart: 1, commitSha: "abc1234" },
            approvalBinding: {
              sourceId: "doc-2",
              sourceLocator: "file:repo|docs/a.md|abc1234|1-1",
              sourceDigest: dSrc2,
            },
          },
        ],
        references: [],
      },
    ]);
    assert.equal(multiSource.split("Подтвердить").length - 1, 2);
    assert.ok(verified.includes("Проверено человеком"));
    assert.ok(!verified.includes("Подтвердить"));

    // 4. needs-review — shows attention badge + Confirm button
    const stale = render([
      {
        statement: {
          id: "s3",
          version: 3,
          fragmentField: "summary",
          fragmentId: "summary",
          fragmentDigest: dFrag,
          acceptance: "needs-review",
          freshness: "stale",
        },
        grounds: [
          {
            toId: "adr-1",
            targetLabel: "ADR-001",
            resolvedKind: "decision",
            resolvedEvidence: { sourceKind: "decision" },
            approvalBinding: { sourceId: "adr-1", sourceLocator: "decision:adr-1@2", sourceDigest: dSrc },
          },
        ],
        references: [],
      },
    ]);
    assert.ok(stale.includes("Требует проверки"));
    assert.ok(stale.includes("ADR-001"));
    assert.ok(stale.includes("Подтвердить"));

    // 5. accepted WITHOUT server-verified ownerApproved === true MUST NOT show verified
    const unverifiedAccepted = render([
      {
        statement: {
          id: "s4",
          version: 4,
          fragmentField: "summary",
          fragmentId: "summary",
          acceptance: "accepted",
          freshness: "fresh",
        },
        grounds: [{ toId: "doc-1", evidence: { path: "README.md", lineStart: 1, commitSha: "abc1234" } }],
        references: [],
      },
    ]);
    assert.ok(!unverifiedAccepted.includes("Проверено человеком"));
    assert.ok(unverifiedAccepted.includes("Требует проверки"));

    // 6. header Confirmation hides Confirm button on ungrounded role card
    const headerCtx: UiComponentContext = {
      ...uiCtx(true),
      operations: [{ name: "role.confirm", owner: "role", description: "Confirm role" }],
    };
    const headerUngrounded = renderToStaticMarkup(
      createElement(Confirmation, {
        context: headerCtx,
        actions: {
          loaded: {
            prefix: "role",
            rawEntity: {},
            rawSchema: {},
            binding: roleBinding,
            incoming: [],
            outgoing: [],
            translation: {
              status: "none",
              contentLanguage: "",
              overlayRevision: 0,
              translatableFields: [],
              rawEntries: {},
              freshFields: [],
              staleFields: [],
            },
            model: {
              ...roleModel,
              schema: { ...roleModel.schema, grounding: { blocks: [{ field: "summary", kind: "field" }] } },
              fragmentStatements: [],
            },
          },
          canEdit: false,
          canEditObject: false,
          canWriteTranslation: false,
          editing: false,
          onToggleEdit: () => {},
          onCloseEdit: () => {},
          onChanged: () => {},
        },
      }),
    );
    assert.equal(headerUngrounded, "");
  } finally {
    installLocalization(undefined);
  }
});

test("BodyRegion renders clickable blocks for role summary and responsibilities without header info icons", () => {
  const model: UiObjectModel = {
    ...roleModel,
    schema: {
      ...roleModel.schema,
      grounding: {
        blocks: [
          { field: "summary", kind: "field" },
          { field: "responsibilities", kind: "text-list" },
        ],
      },
    },
    body: [
      { kind: "value", id: "summary", format: "markdown", value: "Отвечает за состав пространства" },
      { kind: "value", id: "responsibilities", format: "plain", value: ["Утверждать решения", "Проверять карточки"] },
    ],
  };
  const html = renderToStaticMarkup(
    createElement(BodyRegion, { context: uiCtx(), model, binding: roleBinding, onFragment: () => {} }),
  );
  assert.ok(html.includes('data-groundable-field="summary"'));
  assert.ok(html.includes('data-groundable-list="responsibilities"'));
  assert.ok(html.includes("Утверждать решения"));
  assert.ok(html.includes("Проверять карточки"));
  assert.ok(!html.includes("Разобрать фрагмент"));
});

test("approving standalone statement before has-statement does NOT verify card after attaching", async () => {
  const plugins = [createMemoryGraphStorage(), createGraph(undefined, policy)];
  const grants = Object.fromEntries(
    plugins.map(({ manifest: m }) => [m.id, { read: m.requires, provide: m.provides }]),
  );
  const kernel = createKernel({ plugins, grants });
  await kernel.start();
  try {
    await kernel.use(graph, async (g) => {
      const sig = new AbortController().signal;
      const text = "Standalone approved claim";
      const ev = { source: "repo", path: "README.md", commitSha: "abc1234", lineStart: 1, lineEnd: 1 };
      const [srcDigest, sumDigest] = await Promise.all([sha256Hex(text), fragmentTextDigest(text)]);

      // Seed source + standalone statement (with fragment fields, NO has-statement edge yet)
      assert.equal(
        (
          await g.apply(
            makeScope(ownerAudit),
            "seed-standalone",
            [
              {
                kind: "node",
                value: { id: "doc-1", entityType: "document", fillMode: "deterministic", content: text, evidence: ev },
              },
              {
                kind: "node",
                value: {
                  id: "st-solo",
                  entityType: "statement",
                  version: 1,
                  text,
                  acceptance: "proposed",
                  freshness: "fresh",
                  fragmentField: "summary",
                  fragmentId: "summary",
                  fragmentDigest: sumDigest,
                },
              },
              {
                kind: "edge",
                value: {
                  id: "e-ground-solo",
                  fromId: "st-solo",
                  toId: "doc-1",
                  relationType: "grounded-in",
                  active: true,
                  evidence: { ...ev, digest: srcDigest },
                },
              },
            ],
            sig,
          )
        ).outcome,
        "committed",
      );

      // Owner approves standalone statement BEFORE any has-statement link
      const approved = await g.apply(
        makeScope(ownerAudit),
        "approve-solo",
        [
          {
            kind: "node",
            value: {
              id: "st-solo",
              entityType: "statement",
              version: 2,
              text,
              acceptance: "accepted",
              freshness: "fresh",
              fragmentField: "summary",
              fragmentId: "summary",
              fragmentDigest: sumDigest,
            },
          },
        ],
        sig,
        { id: "st-solo", expectedVersion: 1, observedVersion: 1, patch: { acceptance: "accepted" } },
      );
      assert.equal(approved.outcome, "committed");

      // Standalone approval MUST NOT carry entityId/fragment fields
      const read = await g.read(makeScope(ownerAudit), { ids: ["node:st-solo"], includeJustifications: true }, sig);
      const approval = z.object({ fact: z.object({ ownerApproval: graphRow }) }).parse(read.items[0])
        .fact.ownerApproval;
      assert.equal(approval.entityId, undefined);
      assert.equal(approval.fragmentField, undefined);
      assert.equal(approval.fragmentId, undefined);
      assert.equal(approval.fragmentDigest, undefined);

      // Later attaching st-solo to an active card MUST fail validation (NOT verified!)
      const attach = await g.apply(
        makeScope(agentAudit),
        "attach-solo",
        [
          {
            kind: "node",
            value: { id: "role-late", entityType: "role", version: 1, name: "Late", summary: text, status: "active" },
          },
          {
            kind: "edge",
            value: {
              id: "e-has-late",
              fromId: "role-late",
              toId: "st-solo",
              relationType: "has-statement",
              active: true,
              evidence: "st-solo",
            },
          },
        ],
        sig,
      );
      assert.equal(attach.outcome, "rolled_back");
      assert.equal(attach.gaps?.[0]?.code, "unverified_evidence");
    });
  } finally {
    await kernel.stop();
  }
});

test("two sources and two cards: only exact expectedApproval pair is accepted; stale ground replacement fails", async () => {
  const plugins = [createMemoryGraphStorage(), createGraph(undefined, policy)];
  const grants = Object.fromEntries(
    plugins.map(({ manifest: m }) => [m.id, { read: m.requires, provide: m.provides }]),
  );
  const kernel = createKernel({ plugins, grants });
  await kernel.start();
  try {
    await kernel.use(graph, async (g) => {
      const sig = new AbortController().signal;
      const text = "Shared exact-pair claim";
      const ev1 = { source: "repo", path: "a.md", commitSha: "abc1234", lineStart: 1, lineEnd: 1 };
      const ev2 = { source: "repo", path: "b.md", commitSha: "abc1234", lineStart: 1, lineEnd: 1 };
      const src1Text = "Source one excerpt";
      const src2Text = "Source two excerpt";
      const [d1, d2, sumDigest] = await Promise.all([
        sha256Hex(src1Text),
        sha256Hex(src2Text),
        fragmentTextDigest(text),
      ]);
      const loc1 = `file:${ev1.source}|${ev1.path}|${ev1.commitSha}|1-1`;
      const loc2 = `file:${ev2.source}|${ev2.path}|${ev2.commitSha}|1-1`;

      const seeded = await g.apply(
        makeScope(ownerAudit),
        "seed-two",
        [
          {
            kind: "node",
            value: { id: "doc-1", entityType: "document", fillMode: "deterministic", content: src1Text, evidence: ev1 },
          },
          {
            kind: "node",
            value: { id: "doc-2", entityType: "document", fillMode: "deterministic", content: src2Text, evidence: ev2 },
          },
          {
            kind: "node",
            value: { id: "role-1", entityType: "role", version: 1, name: "R1", summary: text, status: "draft" },
          },
          {
            kind: "node",
            value: { id: "role-2", entityType: "role", version: 1, name: "R2", summary: text, status: "draft" },
          },
          {
            kind: "node",
            value: {
              id: "st-2",
              entityType: "statement",
              version: 1,
              text,
              acceptance: "proposed",
              freshness: "fresh",
              fragmentField: "summary",
              fragmentId: "summary",
              fragmentDigest: sumDigest,
            },
          },
          {
            kind: "edge",
            value: {
              id: "eg-1",
              fromId: "st-2",
              toId: "doc-1",
              relationType: "grounded-in",
              active: true,
              evidence: { ...ev1, digest: d1 },
            },
          },
          {
            kind: "edge",
            value: {
              id: "eg-2",
              fromId: "st-2",
              toId: "doc-2",
              relationType: "grounded-in",
              active: true,
              evidence: { ...ev2, digest: d2 },
            },
          },
          {
            kind: "edge",
            value: { id: "eh-1", fromId: "role-1", toId: "st-2", relationType: "has-statement", active: true },
          },
          {
            kind: "edge",
            value: { id: "eh-2", fromId: "role-2", toId: "st-2", relationType: "has-statement", active: true },
          },
        ],
        sig,
      );
      assert.equal(seeded.outcome, "committed");

      const approveNode = (version: number) => ({
        kind: "node",
        value: {
          id: "st-2",
          entityType: "statement",
          version,
          text,
          acceptance: "accepted",
          freshness: "fresh",
          fragmentField: "summary",
          fragmentId: "summary",
          fragmentDigest: sumDigest,
        },
      });

      // Incomplete expectedApproval (missing entityId) MUST roll back
      const incomplete = await g.apply(makeScope(ownerAudit), "approve-incomplete", [approveNode(2)], sig, {
        id: "st-2",
        expectedVersion: 1,
        observedVersion: 1,
        patch: { acceptance: "accepted" },
        expectedApproval: {
          sourceId: "doc-2",
          sourceLocator: loc2,
          sourceDigest: d2,
          statementVersion: 1,
        },
      });
      assert.equal(incomplete.outcome, "rolled_back");

      // Exact pair for (role-2, doc-2) commits and binds strictly to role-2 + doc-2
      const exact = await g.apply(makeScope(ownerAudit), "approve-exact-2", [approveNode(2)], sig, {
        id: "st-2",
        expectedVersion: 1,
        observedVersion: 1,
        patch: { acceptance: "accepted" },
        expectedApproval: {
          entityId: "role-2",
          fragmentField: "summary",
          fragmentId: "summary",
          fragmentDigest: sumDigest,
          sourceId: "doc-2",
          sourceLocator: loc2,
          sourceDigest: d2,
          statementVersion: 1,
        },
      });
      assert.equal(exact.outcome, "committed");
      const after = await g.read(makeScope(ownerAudit), { ids: ["node:st-2"], includeJustifications: true }, sig);
      const oa = z.object({ fact: z.object({ ownerApproval: graphRow }) }).parse(after.items[0]).fact.ownerApproval;
      assert.equal(oa.entityId, "role-2");
      assert.equal(oa.sourceId, "doc-2");
      assert.equal(oa.sourceLocator, loc2);
      assert.equal(oa.sourceDigest, d2);

      // role-2 activates cleanly; role-1 is rejected (bound to role-2 only)
      const act2 = await g.apply(
        makeScope(ownerAudit),
        "act-role-2",
        [
          {
            kind: "node",
            value: { id: "role-2", entityType: "role", version: 2, name: "R2", summary: text, status: "active" },
          },
        ],
        sig,
      );
      assert.equal(act2.outcome, "committed");
      const act1 = await g.apply(
        makeScope(ownerAudit),
        "act-role-1",
        [
          {
            kind: "node",
            value: { id: "role-1", entityType: "role", version: 2, name: "R1", summary: text, status: "active" },
          },
        ],
        sig,
      );
      assert.equal(act1.outcome, "rolled_back");
      assert.equal(act1.gaps?.[0]?.code, "unverified_evidence");

      // Replace grounded-in doc-1 edge with different evidence between read and approve -> server rejects stale pair
      const replaced = await g.apply(
        makeScope(ownerAudit),
        "replace-eg-1",
        [
          {
            kind: "edge",
            value: {
              id: "eg-1",
              fromId: "st-2",
              toId: "doc-1",
              relationType: "grounded-in",
              active: true,
              evidence: { ...ev1, lineStart: 2, lineEnd: 2, digest: "f".repeat(64) },
            },
          },
        ],
        sig,
      );
      assert.equal(replaced.outcome, "committed");
      const readAfterReplace = await g.read(
        makeScope(ownerAudit),
        { ids: ["node:st-2"], includeJustifications: true },
        sig,
      );
      const curVer = (readAfterReplace.items[0] as { fact: { value: { version: number } } }).fact.value.version;
      const staleApprove = await g.apply(makeScope(ownerAudit), "approve-stale-eg-1", [approveNode(curVer + 1)], sig, {
        id: "st-2",
        expectedVersion: curVer,
        observedVersion: curVer,
        patch: { acceptance: "accepted" },
        expectedApproval: {
          entityId: "role-1",
          fragmentField: "summary",
          fragmentId: "summary",
          fragmentDigest: sumDigest,
          sourceId: "doc-1",
          sourceLocator: loc1,
          sourceDigest: d1,
          statementVersion: curVer,
        },
      });
      assert.equal(staleApprove.outcome, "rolled_back");
    });
  } finally {
    await kernel.stop();
  }
});

test("editing anchor or freshness on proposed statement invalidates dependent active card; statement cannot ground statement", async () => {
  const prevStmt = nodeRow("st-prop", {
    entityType: "statement",
    version: 1,
    text: "Proposed claim",
    acceptance: "proposed",
    freshness: "fresh",
    fragmentField: "summary",
    fragmentId: "summary",
    fragmentDigest: "a".repeat(64),
  });
  const nextAnchorStmt = nodeRow("st-prop", {
    entityType: "statement",
    version: 2,
    text: "Proposed claim",
    acceptance: "proposed",
    freshness: "fresh",
    fragmentField: "summary",
    fragmentId: "summary",
    fragmentDigest: "b".repeat(64),
  });
  const nextStaleStmt = nodeRow("st-prop", {
    entityType: "statement",
    version: 2,
    text: "Proposed claim",
    acceptance: "proposed",
    freshness: "stale",
    fragmentField: "summary",
    fragmentId: "summary",
    fragmentDigest: "a".repeat(64),
  });
  const card = nodeRow("role-prop", {
    entityType: "role",
    version: 1,
    name: "Editor",
    status: "active",
    summary: "Proposed claim",
  });
  const has = edgeRow("role-prop", "has-statement", "st-prop");

  const anchorInv = await collectGroundingInvalidations(
    memTx([nextAnchorStmt, card, has]),
    [nextAnchorStmt],
    new Map([[prevStmt.id, prevStmt]]),
    policy,
    Date.now(),
  );
  assert.equal(
    (anchorInv.find((r) => r.id === "node:role-prop")?.fact as { value?: { status?: string } })?.value?.status,
    "needs-review",
  );

  const staleInv = await collectGroundingInvalidations(
    memTx([nextStaleStmt, card, has]),
    [nextStaleStmt],
    new Map([[prevStmt.id, prevStmt]]),
    policy,
    Date.now(),
  );
  assert.equal(
    (staleInv.find((r) => r.id === "node:role-prop")?.fact as { value?: { status?: string } })?.value?.status,
    "needs-review",
  );

  // Accepted statement CANNOT serve as a grounded-in decision source for another statement in Step 1
  const text = "Upstream statement";
  const d = await fragmentTextDigest(text);
  const upstreamStmt = nodeRow(
    "st-up",
    { entityType: "statement", version: 2, text, acceptance: "accepted", freshness: "fresh" },
    { ownerApproval: { version: 2, textDigest: d, sourceDigest: d } },
  );
  const downstreamStmt = nodeRow("st-down", {
    entityType: "statement",
    version: 1,
    text,
    acceptance: "proposed",
    freshness: "fresh",
    fragmentField: "summary",
    fragmentId: "summary",
    fragmentDigest: d,
  });
  const chainGround = edgeRow("st-down", "grounded-in", "st-up", { evidence: { sourceKind: "decision" } });
  const chainHas = edgeRow("role-chain", "has-statement", "st-down");
  const chainCard = nodeRow("role-chain", { entityType: "role", name: "Chain", summary: text, status: "active" });
  const chainGaps = await validateReferences(
    memTx([upstreamStmt, downstreamStmt, chainGround, chainHas, chainCard]),
    [chainCard],
    policy,
    makeScope(agentAudit),
  );
  assert.equal(chainGaps[0]?.code, "unverified_evidence");
});

async function withTestGraph(fn: (g: import("../packages/contracts/graph/src/index.ts").Graph) => Promise<void>) {
  const plugins = [createMemoryGraphStorage(), createGraph(undefined, policy)];
  const grants = Object.fromEntries(
    plugins.map(({ manifest: m }) => [m.id, { read: m.requires, provide: m.provides }]),
  );
  const kernel = createKernel({ plugins, grants });
  await kernel.start();
  try {
    await kernel.use(graph, fn);
  } finally {
    await kernel.stop();
  }
}

test("rejects mixed file+external evidence in verifier, statement details, and FragmentInspector", async () => {
  const readmeText = "Editors review and publish architecture cards.";
  const srcDigest = await sha256Hex(readmeText);
  const quote = "Forged external quote";
  const quoteDigest = await fragmentTextDigest(quote);
  const evFile = { source: "repo", path: "README.md", commitSha: "abc1234", lineStart: 1, lineEnd: 1 };
  const docRow = nodeRow("doc-1", {
    entityType: "document",
    fillMode: "deterministic",
    content: readmeText,
    evidence: evFile,
  });
  const adrText = "Use exact binding";
  const adrDigest = await fragmentTextDigest(adrText);
  const adrRow = nodeRow(
    "adr-1",
    { entityType: "adr", status: "accepted", version: 1, title: adrText, text: adrText },
    { ownerApproval: { version: 1, textDigest: adrDigest } },
  );

  const mixedFileEv = { ...evFile, digest: srcDigest, url: "https://evil.example/spec", quote };
  const mixedFileUrlOnly = { ...evFile, digest: srcDigest, url: "https://evil.example/spec" };
  const mixedFileQuoteOnly = { ...evFile, digest: srcDigest, quote };
  const mixedKindEv = { ...evFile, digest: srcDigest, sourceKind: "external" };
  const mixedDecisionEv = { sourceKind: "decision", url: "https://evil.example/spec", quote };
  const mixedExternalEv = { url: "https://example.org/spec", quote, digest: quoteDigest, path: "README.md" };

  assert.equal((await verifySourceRow(docRow, { ...evFile, digest: srcDigest }))?.kind, "file");
  for (const bad of [mixedFileEv, mixedFileUrlOnly, mixedFileQuoteOnly, mixedKindEv]) {
    assert.equal(await verifySourceRow(docRow, bad), undefined);
    assert.equal(await verifySourceForApproval(docRow, bad), undefined);
  }
  assert.equal(await verifySourceRow(adrRow, mixedDecisionEv), undefined);
  assert.equal(await verifySourceForApproval(adrRow, mixedDecisionEv), undefined);
  assert.equal(await verifySourceForApproval(docRow, mixedExternalEv), undefined);

  // statement/src/sources.ts details() omits resolvedKind and approvalBinding for mixed evidence
  await withTestGraph(async (g) => {
    const scope = makeScope(ownerAudit);
    const sig = new AbortController().signal;
    const seed = await g.apply(
      scope,
      "mix-seed",
      [
        {
          kind: "node",
          value: {
            id: "doc-1",
            entityType: "document",
            fillMode: "deterministic",
            content: readmeText,
            evidence: evFile,
          },
        },
        {
          kind: "node",
          value: {
            id: "st-mix",
            entityType: "statement",
            version: 1,
            text: "Mix",
            acceptance: "proposed",
            freshness: "fresh",
          },
        },
        {
          kind: "edge",
          value: {
            id: "e-mix",
            fromId: "st-mix",
            relationType: "grounded-in",
            toId: "doc-1",
            active: true,
            evidence: mixedFileEv,
          },
        },
        {
          kind: "node",
          value: {
            id: "st-ok",
            entityType: "statement",
            version: 1,
            text: "Ok",
            acceptance: "proposed",
            freshness: "fresh",
          },
        },
        {
          kind: "edge",
          value: {
            id: "e-ok",
            fromId: "st-ok",
            relationType: "grounded-in",
            toId: "doc-1",
            active: true,
            evidence: { ...evFile, digest: srcDigest },
          },
        },
      ],
      sig,
    );
    assert.equal(seed.outcome, "committed");
    const access = {
      graph: g,
      scope,
      signal: sig,
      context: {
        describeWorkspaceReads: (names: readonly string[]) => names.map((name) => ({ name })),
      } as never,
      now: () => EPOCH,
    };
    const [mixDetail, okDetail] = await statementDetails(access, [
      {
        node: { id: "st-mix", entityType: "statement", title: "Mix", version: 1 },
        edges: [
          {
            id: "e-mix",
            fromId: "st-mix",
            toId: "doc-1",
            relationType: "grounded-in",
            active: true,
            evidence: mixedFileEv,
          },
        ],
      },
      {
        node: { id: "st-ok", entityType: "statement", title: "Ok", version: 1 },
        edges: [
          {
            id: "e-ok",
            fromId: "st-ok",
            toId: "doc-1",
            relationType: "grounded-in",
            active: true,
            evidence: { ...evFile, digest: srcDigest },
          },
        ],
      },
    ] as never);
    const mixEdge = graphRow.parse(mixDetail?.outgoing[0]);
    const okEdge = graphRow.parse(okDetail?.outgoing[0]);
    assert.equal(mixEdge["approvalBinding"], undefined);
    assert.equal(mixEdge["resolvedKind"], undefined);
    assert.equal(okEdge["resolvedKind"], "file");
    assert.equal(graphRow.parse(okEdge.resolvedEvidence)["url"], undefined);
    assert.equal(graphRow.parse(okEdge.resolvedEvidence)["quote"], undefined);
    assert.ok(okEdge["approvalBinding"]);
  });

  // FragmentInspector renders strictly from resolvedKind/resolvedEvidence, ignoring spoofed raw evidence fields
  const dFrag = "a".repeat(64);
  const renderInspector = (ground: JsonObject) =>
    renderToStaticMarkup(
      createElement(FragmentInspector, {
        context: uiCtx(true),
        model: {
          ...roleModel,
          fragmentStatements: [
            {
              statement: {
                id: "s-mix",
                version: 1,
                fragmentField: "summary",
                fragmentId: "summary",
                fragmentDigest: dFrag,
                acceptance: "proposed",
                freshness: "fresh",
              },
              grounds: [ground],
              references: [],
            },
          ],
        },
        address: { field: "summary", fragmentId: "summary", text: "Управляет пространством" },
        onBack: () => {},
      }),
    );

  // Server resolved as file, but raw evidence has spoofed url/quote -> must NOT render external link or quote
  const spoofedFileHtml = renderInspector({
    toId: "doc-1",
    resolvedKind: "file",
    resolvedEvidence: evFile,
    evidence: mixedFileEv,
    approvalBinding: {
      sourceId: "doc-1",
      sourceLocator: "file:repo|README.md|abc1234|1-1",
      sourceDigest: srcDigest,
    },
  });
  assert.ok(spoofedFileHtml.includes("README.md:1"));
  assert.ok(!spoofedFileHtml.includes("https://evil.example/spec"));
  assert.ok(!spoofedFileHtml.includes("Forged external quote"));
  assert.ok(spoofedFileHtml.includes("Confirm"));

  // Server rejected mixed evidence (no resolvedKind) -> must NOT render spoofed url/quote OR Confirm button
  const rejectedMixHtml = renderInspector({
    toId: "doc-1",
    targetLabel: "README",
    evidence: mixedFileEv,
    approvalBinding: {
      sourceId: "doc-1",
      sourceLocator: "file:repo|README.md|abc1234|1-1",
      sourceDigest: srcDigest,
    },
  });
  assert.ok(rejectedMixHtml.includes("README"));
  assert.ok(!rejectedMixHtml.includes("https://evil.example/spec"));
  assert.ok(!rejectedMixHtml.includes("Forged external quote"));
  assert.ok(!rejectedMixHtml.includes("Confirm"));
});

test("rejects untrusted agent document/note as file-like source while allowing human/deterministic ones", async () => {
  const bodyText = "Trusted doc content";
  const digest = await sha256Hex(bodyText);
  const textDigest = await fragmentTextDigest(bodyText);
  const ev = { source: "repo", path: "docs/note.md", commitSha: "abc1234", lineStart: 1, lineEnd: 1 };
  const groundEv = { ...ev, digest };

  const agentDoc = nodeRow("doc-agent", {
    entityType: "document",
    fillMode: "agent",
    authorKind: "agent",
    content: bodyText,
    evidence: ev,
  });
  const plainUnownedNote = nodeRow("note-plain", {
    entityType: "note",
    text: bodyText,
    evidence: ev,
  });
  const spoofedOwnerFlagAgent = nodeRow(
    "doc-agent-flag",
    { entityType: "document", fillMode: "agent", content: bodyText, evidence: ev },
    { ownerCreated: true },
  );
  const humanDoc = nodeRow(
    "doc-human",
    { entityType: "document", title: bodyText, content: bodyText, evidence: ev },
    { ownerCreated: true },
  );
  const approvedAgentDoc = nodeRow(
    "doc-approved",
    { entityType: "document", fillMode: "agent", version: 2, title: bodyText, content: bodyText, evidence: ev },
    { ownerApproval: { version: 2, textDigest } },
  );
  const staleApprovedAgentDoc = nodeRow(
    "doc-stale-approved",
    { entityType: "document", fillMode: "agent", version: 3, title: bodyText, content: bodyText, evidence: ev },
    { ownerApproval: { version: 2, textDigest } },
  );

  for (const untrusted of [agentDoc, plainUnownedNote, spoofedOwnerFlagAgent, staleApprovedAgentDoc]) {
    assert.equal(await verifySourceRow(untrusted, groundEv), undefined);
    assert.equal(await verifySourceForApproval(untrusted, groundEv), undefined);
  }
  assert.equal((await verifySourceRow(humanDoc, groundEv))?.kind, "file");
  assert.equal((await verifySourceRow(approvedAgentDoc, groundEv))?.kind, "file");

  // End-to-end via statement/src/sources.ts details()
  await withTestGraph(async (g) => {
    const scope = makeScope(ownerAudit);
    const sig = new AbortController().signal;
    const seed = await g.apply(
      scope,
      "seed-doc-trust",
      [
        {
          kind: "node",
          value: { id: "doc-human", entityType: "document", title: bodyText, content: bodyText, evidence: ev },
        },
        {
          kind: "node",
          value: {
            id: "st-h",
            entityType: "statement",
            version: 1,
            text: "From human doc",
            acceptance: "proposed",
            freshness: "fresh",
          },
        },
        {
          kind: "edge",
          value: {
            id: "e-h",
            fromId: "st-h",
            relationType: "grounded-in",
            toId: "doc-human",
            active: true,
            evidence: groundEv,
          },
        },
      ],
      sig,
    );
    assert.equal(seed.outcome, "committed");
    const access = {
      graph: g,
      scope,
      signal: sig,
      context: {
        describeWorkspaceReads: (names: readonly string[]) => names.map((name) => ({ name })),
      } as never,
      now: () => EPOCH,
    };
    const [humanDetail] = await statementDetails(access, [
      {
        node: { id: "st-h", entityType: "statement", title: "From human doc", version: 1 },
        edges: [
          {
            id: "e-h",
            fromId: "st-h",
            toId: "doc-human",
            relationType: "grounded-in",
            active: true,
            evidence: groundEv,
          },
        ],
      },
    ] as never);
    assert.equal(graphRow.parse(humanDetail?.outgoing[0])["resolvedKind"], "file");

    // Agent cannot create an ungrounded note and ground a statement on it in the same batch
    const agentSelfGround = await g.apply(
      makeScope(agentAudit),
      "agent-self-note",
      [
        {
          kind: "node",
          value: {
            id: "note-agent",
            entityType: "note",
            fillMode: "agent",
            authorKind: "agent",
            text: bodyText,
            evidence: ev,
          },
        },
        {
          kind: "node",
          value: {
            id: "st-agent-note",
            entityType: "statement",
            version: 1,
            authorKind: "agent",
            text: bodyText,
            acceptance: "proposed",
            freshness: "fresh",
          },
        },
        {
          kind: "edge",
          value: {
            id: "e-an",
            fromId: "st-agent-note",
            relationType: "grounded-in",
            toId: "note-agent",
            active: true,
            evidence: groundEv,
          },
        },
      ],
      sig,
    );
    assert.equal(agentSelfGround.outcome, "rolled_back");

    // Even if a pre-existing unapproved agent note is already in graph storage,
    // statement/src/sources.ts details() omits resolvedKind and approvalBinding for it.
    const legacyRows = [
      {
        id: "node:note-legacy",
        validFrom: EPOCH,
        fact: {
          kind: "node",
          value: {
            id: "note-legacy",
            entityType: "note",
            fillMode: "agent",
            authorKind: "agent",
            text: bodyText,
            evidence: ev,
          },
        },
      },
      {
        id: "node:st-legacy",
        validFrom: EPOCH,
        fact: {
          kind: "node",
          value: {
            id: "st-legacy",
            entityType: "statement",
            version: 1,
            text: "From legacy note",
            acceptance: "proposed",
            freshness: "fresh",
          },
        },
      },
      {
        id: "edge:e-legacy",
        validFrom: EPOCH,
        fact: {
          kind: "edge",
          value: {
            id: "e-legacy",
            fromId: "st-legacy",
            relationType: "grounded-in",
            toId: "note-legacy",
            active: true,
            evidence: groundEv,
          },
        },
      },
    ];
    const mockGraph = {
      read: async (_sc: Scope, q: { ids?: readonly string[]; edgeEndpointId?: string }) => {
        if (q.ids) return { items: legacyRows.filter((r) => q.ids?.includes(r.id)) };
        if (q.edgeEndpointId) return { items: legacyRows.filter((r) => r.fact.kind === "edge") };
        return { items: [] };
      },
    };
    const [noteDetail] = await statementDetails({ ...access, graph: mockGraph as never }, [
      {
        node: { id: "st-legacy", entityType: "statement", title: "From legacy note", version: 1 },
        edges: [
          {
            id: "e-legacy",
            fromId: "st-legacy",
            toId: "note-legacy",
            relationType: "grounded-in",
            active: true,
            evidence: groundEv,
          },
        ],
      },
    ] as never);
    assert.equal(graphRow.parse(noteDetail?.outgoing[0])["approvalBinding"], undefined);
    assert.equal(graphRow.parse(noteDetail?.outgoing[0])["resolvedKind"], undefined);
  });
});
