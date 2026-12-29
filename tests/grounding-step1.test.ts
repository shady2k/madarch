import assert from "node:assert/strict";
import { installLocalization } from "../packages/contracts/i18n/src/index.ts";
import { test } from "bun:test";
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Audit } from "../packages/contracts/audit/src/index.ts";
import type { GraphTransaction, Justification, Scope } from "../packages/contracts/graph/src/index.ts";
import type {
  UiButtonProps,
  UiComponentContext,
  UiDisclosureProps,
  UiObjectBinding,
  UiObjectModel,
  UiPageHeaderProps,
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
import { collectGroundingInvalidations, fragmentTextDigest, sha256Hex } from "../plugins/data/graph/src/grounding.ts";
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
const nodeRow = (id: string, value: Record<string, unknown>, extra: Record<string, unknown> = {}): Justification => ({
  id: `node:${id}`,
  validFrom: EPOCH,
  fact: { kind: "node", ...extra, value: { id, ...value } },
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

test("role and persona declare user-journey in reverse endpoints.primaryActor", () => {
  assert.ok(roleSchema.relations.endpoints.primaryActor[0].includes("user-journey"));
  assert.ok(personaSchema.relations.endpoints.primaryActor[0].includes("user-journey"));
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

      // Interactive human owner approves WITHOUT overwriting authorKind/fillMode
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
        { id: "st-agent", expectedVersion: 1, observedVersion: 1, patch: { acceptance: "accepted" } },
      );
      assert.equal(approved.outcome, "committed");

      const page = await g.read(makeScope(ownerAudit), { ids: ["node:st-agent"], includeJustifications: true }, sig);
      const fact = (
        page.items[0] as { fact: { value: Record<string, unknown>; ownerApproval: Record<string, unknown> } }
      ).fact;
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
  assert.equal((nextStmt?.fact as Record<string, unknown>)?.ownerApproval, undefined);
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

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const components: Record<string, (props: Record<string, unknown>) => ReactElement | null> = {
  "ui.page-header": (props) => PageHeaderPlugin({ context: {} as never, props: props as unknown as UiPageHeaderProps }),
  "ui.disclosure": (props) => DisclosurePlugin({ context: {} as never, props: props as unknown as UiDisclosureProps }),
  "ui.button": (props) => ButtonPlugin({ context: uiCtx() as never, props: props as unknown as UiButtonProps }),
  "ui.badge": (props) => createElement("span", { "data-badge": str(props.variant) }, props.children as ReactNode),
  "ui.inline-content": (props) => createElement("p", null, str(props.source)),
  "ui.alert": (props) => createElement("div", { "data-alert": str(props.variant) }, props.children as ReactNode),
  "ui.file-card": (props) => createElement("pre", { "data-file-card": str(props.path) }, str(props.content)),
  "ui.stack": (props) => createElement("div", null, props.children as ReactNode),
};

function uiCtx(canApprove = true): UiComponentContext {
  return {
    instanceId: "test",
    componentId: "page.object",
    operations: canApprove ? [{ name: "statement.update", owner: "statement" }] : [],
    signal: new AbortController().signal,
    hasReactComponent: (id: string) => Object.hasOwn(components, id),
    component: (id: string) => components[id] ?? (() => null),
    invoke: () => Promise.resolve({}),
  } as unknown as UiComponentContext;
}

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
    const base = {
      ref: { entityKind: "org.role", id: "role-1" },
      title: "Владелец пространства",
      properties: {},
      body: [],
    };
    const render = (
      fragmentStatements: readonly unknown[],
      address = { field: "summary", fragmentId: "summary", text: "Управляет пространством" },
    ) =>
      renderToStaticMarkup(
        createElement(FragmentInspector, {
          context: uiCtx(true),
          model: { ...base, fragmentStatements } as unknown as UiObjectModel,
          address,
          onBack: () => {},
        }),
      );

    // 1. ungrounded — hides Confirm button
    const ungrounded = render([]);
    assert.ok(ungrounded.includes("Нет основания"));
    assert.ok(!ungrounded.includes("Подтвердить"));

    // 2. grounded — exact wording + Confirm button + external link
    const grounded = render([
      {
        statement: {
          id: "s1",
          version: 1,
          fragmentField: "summary",
          fragmentId: "summary",
          acceptance: "proposed",
          freshness: "fresh",
        },
        grounds: [{ toId: "ext-1", evidence: { url: "https://example.org/doc", quote: "Цитата источника" } }],
        references: [],
      },
    ]);
    assert.ok(grounded.includes("Подтверждено источником · не проверено человеком"));
    assert.ok(grounded.includes("Подтвердить"));
    assert.ok(grounded.includes("https://example.org/doc"));
    assert.ok(grounded.includes("Цитата источника"));

    // 3. verified — hides Confirm button
    const verified = render([
      {
        statement: {
          id: "s2",
          version: 2,
          fragmentField: "summary",
          fragmentId: "summary",
          acceptance: "accepted",
          ownerApproved: true,
          freshness: "fresh",
        },
        grounds: [{ toId: "doc-1", evidence: { path: "README.md", lineStart: 1, commitSha: "abc1234" } }],
        references: [],
      },
    ]);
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
          acceptance: "needs-review",
          freshness: "stale",
        },
        grounds: [{ toId: "adr-1", targetLabel: "ADR-001" }],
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
    const headerCtx = {
      ...uiCtx(true),
      operations: [{ name: "role.confirm", owner: "role" }],
    } as unknown as UiComponentContext;
    const headerUngrounded = renderToStaticMarkup(
      createElement(Confirmation, {
        context: headerCtx,
        actions: {
          loaded: {
            prefix: "role",
            rawEntity: {},
            model: {
              ref: { entityKind: "org.role", id: "role-1" },
              revision: 1,
              schema: { grounding: { blocks: [{ field: "summary", kind: "field" }] } },
              fragmentStatements: [],
            },
          },
          onChanged: () => {},
        } as never,
      }),
    );
    assert.equal(headerUngrounded, "");
  } finally {
    installLocalization(undefined);
  }
});

test("BodyRegion renders clickable blocks for role summary and responsibilities without header info icons", () => {
  const binding = {
    owner: "role",
    collection: {
      label: "Роли",
      locales: { ru: { "field-summary": "Краткое описание", "field-responsibilities": "Обязанности" } },
    },
  } as unknown as UiObjectBinding;
  const model = {
    ref: { entityKind: "org.role", id: "role-1" },
    title: "Владелец пространства",
    properties: {},
    schema: {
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
  } as unknown as UiObjectModel;
  const html = renderToStaticMarkup(
    createElement(BodyRegion, { context: uiCtx(), model, binding, onFragment: () => {} }),
  );
  assert.ok(html.includes('data-groundable-field="summary"'));
  assert.ok(html.includes('data-groundable-list="responsibilities"'));
  assert.ok(html.includes("Утверждать решения"));
  assert.ok(html.includes("Проверять карточки"));
  assert.ok(!html.includes("Разобрать фрагмент"));
});
