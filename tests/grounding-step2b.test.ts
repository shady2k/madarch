import assert from "node:assert/strict";
import { test } from "bun:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Audit } from "../packages/contracts/audit/src/index.ts";
import type { GraphTransaction, Justification, Scope } from "../packages/contracts/graph/src/index.ts";
import { installLocalization } from "../packages/contracts/i18n/src/index.ts";
import type {
  UiButtonProps,
  UiComponentContext,
  UiDisclosureProps,
  UiObjectBinding,
  UiObjectModel,
  UiPageHeaderProps,
} from "../packages/contracts/ui/src/index.ts";
import { entityExtensions, resolveGroundingPolicy } from "../packages/entity-runtime/src/index.ts";
import { validateReferences, type NodeWritePolicy } from "../plugins/data/graph/src/evidence.ts";
import {
  collectGroundingInvalidations,
  fragmentDigestWithRefs,
  fragmentTextDigest,
  parseFragmentRefs,
  sha256Hex,
} from "../plugins/data/graph/src/grounding.ts";
import { graph } from "../packages/contracts/graph/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
import { schema as roleSchema } from "../plugins/entity/role/src/schema.ts";
import { schema as requirementSchema } from "../plugins/entity/requirement/src/schema.ts";
import { details, redactFragmentRefsOnNodes } from "../plugins/entity/statement/src/sources.ts";
import { createEntityStatement, entityStatement } from "../plugins/entity/statement/src/index.ts";
import { get as statementGet, page as statementPage } from "../plugins/entity/statement/src/queries.ts";
import { FragmentInspector } from "../plugins/page/object/src/fragment-inspector.tsx";
import { BodyRegion } from "../plugins/page/object/src/regions.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import DisclosurePlugin from "../plugins/ui/disclosure/src/browser.tsx";
import InlineContentPlugin from "../plugins/ui/inline-content/src/browser.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";
import type { UiInlineContentProps } from "../packages/contracts/ui/src/index.ts";

const EPOCH = "2026-01-01T00:00:00.000Z";
const nodeRow = (
  id: string,
  entityType: string,
  value: Record<string, unknown> = {},
  extra: Record<string, unknown> = {},
): Justification => ({
  id: `node:${id}`,
  validFrom: EPOCH,
  fact: { kind: "node", ...extra, value: { id, entityType, ...value } },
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

test("graph reference policy only receives string target types", async () => {
  const owner = nodeRow("owner-1", "role", { items: [{ targetRef: "target-1" }] });
  const seen: string[] = [];
  const policy: NodeWritePolicy = () => ({
    referenceFields: ["items"],
    requiredRelations: [],
    registeredTarget: (type) => {
      seen.push(type);
      return true;
    },
  });
  const malformed = nodeRow("target-1", "role", { entityType: 42 });
  const gaps = await validateReferences(memTx([malformed]), [owner], policy);
  assert.deepEqual(
    gaps.map(({ code, field }) => ({ code, field })),
    [{ code: "invalid_target_ref", field: "items[0].targetRef" }],
  );
  assert.deepEqual(seen, []);

  const valid = nodeRow("target-1", "role");
  assert.deepEqual(await validateReferences(memTx([valid]), [owner], policy), []);
  assert.deepEqual(seen, ["role"]);
});

test("diagram reference validation distinguishes absent, malformed, and valid target IDs", async () => {
  const policy: NodeWritePolicy = () => ({
    referenceFields: ["items"],
    requiredRelations: [],
    registeredTarget: (type) => type === "role",
  });
  const target = nodeRow("target-1", "role");
  const items = [{}, { targetRef: false }, { targetRef: "target-1" }, { targetRef: " " }, { targetRef: null }];
  for (const value of [items, JSON.stringify(items)]) {
    const owner = nodeRow("owner-1", "diagram", { items: value });
    const gaps = await validateReferences(memTx([target]), [owner], policy);
    assert.deepEqual(
      gaps.map(({ code, field }) => ({ code, field })),
      [1, 3, 4].map((i) => ({ code: "invalid_target_ref", field: `items[${String(i)}].targetRef` })),
    );
  }
});

test("missing fragment evidence names each stored step ID", async () => {
  const policy: NodeWritePolicy = () => ({
    fragmentField: "steps",
    referenceFields: [],
    requiredRelations: [],
    registeredTarget: () => true,
  });
  const items = [{ id: "first" }, { id: "second" }];
  for (const steps of [items, JSON.stringify(items)]) {
    const owner = nodeRow("owner-1", "scenario", { steps });
    const gaps = await validateReferences(memTx([]), [owner], policy);
    assert.deepEqual(
      gaps.map(({ code }) => code),
      ["unverified_evidence", "unverified_evidence"],
    );
    assert.deepEqual(
      gaps.map(({ fix }) => fix.split(" to ").at(-1)),
      ["steps step first.", "steps step second."],
    );
  }
});

test("graph counts only published relation targets in the declared context", async () => {
  const owner = nodeRow("owner-1", "item");
  const target = nodeRow("target-1", "role", { status: "active" });
  const group = nodeRow("group-1", "group");
  const link = edgeRow("owner-1", "assigned", "target-1");
  const context = edgeRow("target-1", "member-of", "group-1");
  const policy: NodeWritePolicy = () => ({
    referenceFields: [],
    registeredTarget: () => true,
    requiredRelations: [
      {
        relation: "assigned",
        targets: ["role"],
        count: 1,
        requirePublished: true,
        targetContext: { role: [{ relation: "member-of", target: "group" }] },
      },
    ],
  });
  const check = (rows: readonly Justification[]) => validateReferences(memTx([link, group, ...rows]), [owner], policy);
  assert.deepEqual(await check([target, context]), []);
  for (const rows of [[target], [nodeRow("target-1", "role", { status: "draft" }), context]]) {
    assert.deepEqual(
      (await check(rows)).map(({ code, field }) => ({ code, field })),
      [{ code: "missing_relation", field: "assigned" }],
    );
  }
});

const agentAudit = {
  actor: { id: "agent-1", kind: "agent" },
  effectivePrincipal: { id: "agent-1", kind: "agent", scope: { permissions: [] } },
  via: "automation:fill",
} as unknown as Audit;
const agentScope: Scope = { graphId: "g1", subject: "agent-1", revision: "1", audit: agentAudit };

const ADR_PUB = {
  fields: { status: { type: "value-set-value", values: ["proposed", "accepted", "superseded", "deprecated", "rejected"] } },
  grounding: { blocks: [], publication: { field: "status", values: ["accepted"] } },
} as const;

const policy: NodeWritePolicy = (node) => {
  const t = node["entityType"];
  if (t === "role") {
    return { ...resolveGroundingPolicy(roleSchema, node), registeredTarget: () => true, requiredRelations: [] };
  }
  if (t === "requirement") {
    return { ...resolveGroundingPolicy(requirementSchema, node), registeredTarget: () => true, requiredRelations: [] };
  }
  if (t === "adr") {
    return { ...resolveGroundingPolicy(ADR_PUB, node), registeredTarget: () => true, requiredRelations: [] };
  }
  return undefined;
};

test("fragmentDigestWithRefs includes sorted refs and stays backwards-compatible when empty", async () => {
  const text = "Редактор публикует карточку сервиса.";
  assert.equal(await fragmentDigestWithRefs(text, []), await fragmentTextDigest(text));
  assert.equal(await fragmentDigestWithRefs(text), await fragmentTextDigest(text));

  const r1 = [
    { targetId: "role-ed", surface: "Редактор" },
    { targetId: "svc-api", surface: "сервиса" },
  ];
  const r2 = [...r1].reverse();
  const d1 = await fragmentDigestWithRefs(text, r1);
  const d2 = await fragmentDigestWithRefs(text, r2);
  assert.equal(d1, d2);
  assert.notEqual(d1, await fragmentTextDigest(text));
  assert.notEqual(d1, await fragmentDigestWithRefs(text, [{ targetId: "role-ed", surface: "Редактор" }]));
  assert.notEqual(d1, await fragmentDigestWithRefs(text, [{ targetId: "role-other", surface: "Редактор" }, r1[1]!]));
  assert.equal(parseFragmentRefs("not-json"), undefined);
  assert.equal(parseFragmentRefs(JSON.stringify([{ targetId: "x" }])), undefined);
});

test("validates inline entityRef existence, published status, surface presence, and digest", async () => {
  const text = "Редактор обновляет правило доступа в сервисе биллинга.";
  const ev = { source: "repo", path: "README.md", commitSha: "abc1234", lineStart: 1, lineEnd: 1 };
  const doc = nodeRow("doc-1", "document", { fillMode: "deterministic", content: text, evidence: ev });
  const srcDigest = await sha256Hex(text);
  const refs = [
    { targetId: "rule-access", surface: "правило доступа" },
    { targetId: "svc-billing", surface: "сервисе биллинга" },
  ];
  const goodDigest = await fragmentDigestWithRefs(text, refs);
  const role = nodeRow("role-1", "role", { status: "active", summary: text });
  const ruleActive = nodeRow("rule-access", "rule", { status: "active" });
  const svcActive = nodeRow("svc-billing", "service", { status: "active" });
  const stmtOk = nodeRow("st-1", "statement", {
    acceptance: "proposed",
    freshness: "fresh",
    fragmentField: "summary",
    fragmentId: "summary",
    fragmentRefs: JSON.stringify(refs),
    fragmentDigest: goodDigest,
  });
  const baseEdges = [
    edgeRow("st-1", "grounded-in", "doc-1", { evidence: { ...ev, digest: srcDigest } }),
    edgeRow("role-1", "has-statement", "st-1"),
  ];

  assert.deepEqual(
    await validateReferences(
      memTx([doc, role, ruleActive, svcActive, stmtOk, ...baseEdges]),
      [role],
      policy,
      agentScope,
    ),
    [],
  );

  // Draft / retired referenced entity MUST fail
  const ruleDraft = nodeRow("rule-access", "rule", { status: "draft" });
  const draftGaps = await validateReferences(
    memTx([doc, role, ruleDraft, svcActive, stmtOk, ...baseEdges]),
    [role],
    policy,
    agentScope,
  );
  assert.equal(draftGaps[0]?.code, "invalid_target_ref");

  // Missing target entity MUST fail
  const missingGaps = await validateReferences(
    memTx([doc, role, svcActive, stmtOk, ...baseEdges]),
    [role],
    policy,
    agentScope,
  );
  assert.equal(missingGaps[0]?.code, "invalid_target_ref");

  // Surface absent from text MUST fail
  const badSurfaceRefs = [{ targetId: "rule-access", surface: "несуществующая форма" }];
  const stmtSurface = nodeRow("st-1", "statement", {
    acceptance: "proposed",
    freshness: "fresh",
    fragmentField: "summary",
    fragmentId: "summary",
    fragmentRefs: JSON.stringify(badSurfaceRefs),
    fragmentDigest: await fragmentDigestWithRefs(text, badSurfaceRefs),
  });
  const surfaceGaps = await validateReferences(
    memTx([doc, role, ruleActive, stmtSurface, ...baseEdges]),
    [role],
    policy,
    agentScope,
  );
  assert.equal(surfaceGaps[0]?.code, "invalid_target_ref");

  // Text-only digest when refs are present MUST fail with stale_fragment_digest
  const stmtStaleDigest = nodeRow("st-1", "statement", {
    acceptance: "proposed",
    freshness: "fresh",
    fragmentField: "summary",
    fragmentId: "summary",
    fragmentRefs: JSON.stringify(refs),
    fragmentDigest: await fragmentTextDigest(text),
  });
  const staleGaps = await validateReferences(
    memTx([doc, role, ruleActive, svcActive, stmtStaleDigest, ...baseEdges]),
    [role],
    policy,
    agentScope,
  );
  assert.equal(staleGaps[0]?.code, "stale_fragment_digest");
});

test("revoking or unpublishing referenced entity or editing fragmentRefs invalidates card", async () => {
  const ruleActive = nodeRow("rule-1", "rule", { status: "active", statement: "Old" });
  const ruleRetired = nodeRow("rule-1", "rule", { status: "retired", statement: "Old" });
  const ruleRevoked: Justification = { ...ruleActive, revokedAt: "2026-01-02T00:00:00.000Z" };
  const stmt = nodeRow("st-1", "statement", {
    version: 1,
    acceptance: "proposed",
    freshness: "fresh",
    fragmentField: "summary",
    fragmentId: "summary",
    fragmentRefs: JSON.stringify([{ targetId: "rule-1", surface: "правило" }]),
  });
  const card = nodeRow("role-1", "role", { version: 1, status: "active", summary: "Соблюдает правило" });
  const about = edgeRow("st-1", "about", "rule-1");
  const has = edgeRow("role-1", "has-statement", "st-1");

  const unpubInv = await collectGroundingInvalidations(
    memTx([ruleRetired, stmt, card, about, has]),
    [ruleRetired],
    new Map([[ruleActive.id, ruleActive]]),
    policy,
    Date.now(),
  );
  assert.equal(
    (unpubInv.find((r) => r.id === "node:role-1")?.fact as { value?: { status?: string } })?.value?.status,
    "needs-review",
  );

  const revInv = await collectGroundingInvalidations(
    memTx([ruleRevoked, stmt, card, about, has]),
    [ruleRevoked],
    new Map([[ruleActive.id, ruleActive]]),
    policy,
    Date.now(),
  );
  assert.equal(
    (revInv.find((r) => r.id === "node:role-1")?.fact as { value?: { status?: string } })?.value?.status,
    "needs-review",
  );

  const stmtEdited = nodeRow("st-1", "statement", {
    version: 2,
    acceptance: "proposed",
    freshness: "fresh",
    fragmentField: "summary",
    fragmentId: "summary",
    fragmentRefs: JSON.stringify([]),
  });
  const refEditInv = await collectGroundingInvalidations(
    memTx([stmtEdited, card, has]),
    [stmtEdited],
    new Map([[stmt.id, stmt]]),
    policy,
    Date.now(),
  );
  assert.equal(
    (refEditInv.find((r) => r.id === "node:role-1")?.fact as { value?: { status?: string } })?.value?.status,
    "needs-review",
  );
});

test("BodyRegion renders inline ep-mention links and FragmentInspector shows Mentioned entities with type, label, and description", () => {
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
    const comps: Record<string, (props: Record<string, unknown>) => ReactElement | null> = {
      "ui.button": (props) => ButtonPlugin({ context: ctx as never, props: props as unknown as UiButtonProps }),
      "ui.disclosure": (props) =>
        DisclosurePlugin({ context: ctx as never, props: props as unknown as UiDisclosureProps }),
      "ui.page-header": (props) =>
        PageHeaderPlugin({ context: {} as never, props: props as unknown as UiPageHeaderProps }),
      "ui.badge": (props) => createElement("span", null, String(props["children"] ?? "")),
      "ui.inline-content": (props) =>
        InlineContentPlugin({ context: ctx as never, props: props as unknown as UiInlineContentProps }),
    };
    const ctx = {
      instanceId: "test",
      componentId: "page.object",
      hasReactComponent: (name: string) => Object.hasOwn(comps, name),
      component: (name: string) => comps[name] ?? (() => null),
      operations: [],
      signal: new AbortController().signal,
    } as unknown as UiComponentContext;

    const model = {
      ref: { entityKind: "org.role", id: "role-1" },
      revision: 1,
      schema: {
        entityType: "role",
        kind: "org.role",
        titleField: "name",
        fieldRules: [],
        bodyFields: [],
        acceptsBlocks: false,
        grounding: roleSchema.grounding,
      },
      title: "Редактор",
      properties: {},
      body: [{ kind: "value", id: "summary", format: "markdown", value: "Проверяет правило доступа в биллинге." }],
      fragmentStatements: [
        {
          statement: { id: "st-1", fragmentField: "summary", fragmentId: "summary" },
          grounds: [],
          references: [
            {
              ref: { entityKind: "arch.rule", id: "rule-1" },
              entityLabel: "Правило",
              label: "Доступ к публикации",
              surface: "правило доступа",
              description: "Запрещает публикацию без опоры",
              role: false,
            },
          ],
        },
      ],
    } as unknown as UiObjectModel;

    const bodyHtml = renderToStaticMarkup(
      createElement(BodyRegion, {
        context: ctx,
        model,
        binding: { owner: "role", collection: { locales: {} } } as unknown as UiObjectBinding,
        onFragment: () => {},
      }),
    );
    assert.ok(bodyHtml.includes("ep-mention"));
    assert.ok(bodyHtml.includes("#object/arch.rule/rule-1"));
    assert.ok(bodyHtml.includes("правило доступа"));
    assert.ok(
      !bodyHtml.includes("<button") ||
        bodyHtml.indexOf("<a") < bodyHtml.indexOf("<button") ||
        bodyHtml.includes('role="button"'),
    );

    const inspHtml = renderToStaticMarkup(
      createElement(FragmentInspector, {
        context: ctx,
        model,
        address: { field: "summary", fragmentId: "summary", text: "Проверяет правило доступа в биллинге." },
        onBack: () => {},
      }),
    );
    assert.ok(inspHtml.includes("Упомянутые сущности"));
    assert.ok(inspHtml.includes("Правило"));
    assert.ok(inspHtml.includes("Доступ к публикации"));
    assert.ok(inspHtml.includes("Запрещает публикацию без опоры"));
    assert.ok(inspHtml.includes("↗"));

    // Empty mentions hide section cleanly
    const emptyInspHtml = renderToStaticMarkup(
      createElement(FragmentInspector, {
        context: ctx,
        model: { ...model, fragmentStatements: [] },
        address: { field: "summary", fragmentId: "summary" },
        onBack: () => {},
      }),
    );
    assert.ok(!emptyInspHtml.includes("Упомянутые сущности"));
  } finally {
    installLocalization(undefined);
  }
});

async function withMemoryGraph(fn: (g: import("../packages/contracts/graph/src/index.ts").Graph) => Promise<void>) {
  const plugins = [createMemoryGraphStorage(), createGraph(undefined, policy)];
  const grants = Object.fromEntries(
    plugins.map(({ manifest: m }) => [m.id, { read: m.requires, provide: m.provides }]),
  );
  const k = createKernel({
    plugins,
    grants,
    inspectExtensions: ({ name }) => (name === entityStatement.name ? entityExtensions : undefined),
  });
  await k.start();
  try {
    await k.use(graph, fn);
  } finally {
    await k.stop();
  }
}

test("fragmentRefs atomically syncs about edge, forbids unlinking it, and invalidates active card on target revoke", async () => {
  await withMemoryGraph(async (g) => {
    const sig = new AbortController().signal;
    const ownerAudit = {
      actor: { id: "owner", kind: "user", name: "Owner" },
      via: "web",
      effectivePrincipal: { id: "owner", revision: "1", scope: { permissions: ["workspace.owner"] } },
    } as Audit;
    const scope: Scope = { graphId: "ws-2b", subject: "owner", revision: "1", audit: ownerAudit };
    const text = "Соблюдает принятое решение.";
    const ev = { source: "repo", path: "README.md", commitSha: "abc1234", lineStart: 1, lineEnd: 1 };
    const srcDigest = await sha256Hex(text);
    const refs = [{ targetId: "adr-1", surface: "принятое решение" }];
    const digest = await fragmentDigestWithRefs(text, refs);

    // Write statement with fragmentRefs and NO explicit about edge!
    const seed = await g.apply(
      scope,
      "seed-2b",
      [
        { kind: "node", value: { id: "doc-1", entityType: "document", fillMode: "deterministic", content: text, evidence: ev } },
        { kind: "node", value: { id: "adr-1", entityType: "adr", version: 1, status: "accepted", title: "ADR-1" } },
        { kind: "node", value: { id: "role-1", entityType: "role", version: 1, status: "active", name: "Lead", summary: text } },
        {
          kind: "node",
          value: {
            id: "st-1",
            entityType: "statement",
            version: 1,
            authorKind: "person",
            acceptance: "proposed",
            freshness: "fresh",
            fragmentField: "summary",
            fragmentId: "summary",
            fragmentRefs: JSON.stringify(refs),
            fragmentDigest: digest,
          },
        },
        { kind: "edge", value: { id: "g-1", fromId: "st-1", toId: "doc-1", relationType: "grounded-in", active: true, evidence: { ...ev, digest: srcDigest } } },
        { kind: "edge", value: { id: "h-1", fromId: "role-1", toId: "st-1", relationType: "has-statement", active: true } },
      ],
      sig,
    );
    assert.equal(seed.outcome, "committed", JSON.stringify(seed));

    // Derived about edge MUST exist automatically!
    const snap = await g.read(scope, { edgeEndpointId: "st-1", includeJustifications: true, limit: 50 }, sig);
    const aboutEdge = (snap.items ?? [])
      .map((r) => (r as { fact?: { kind?: string; value?: Record<string, unknown> } }).fact)
      .find((f) => f?.kind === "edge" && f.value?.relationType === "about" && f.value?.toId === "adr-1");
    assert.ok(aboutEdge?.value && aboutEdge.value.active === true, "expected derived about edge");

    // Trying to unlink the derived about edge while fragmentRefs still references adr-1 MUST roll back!
    const unlinkBad = await g.apply(
      scope,
      "unlink-about",
      [{ kind: "edge", value: { ...aboutEdge.value, active: false } }],
      sig,
    );
    assert.equal(unlinkBad.outcome, "rolled_back");
    assert.ok(unlinkBad.gaps?.some((gap) => gap.field === "about"));

    // Unpublishing ADR (accepted -> superseded) invalidates st-1 and role-1 to needs-review!
    const unpub = await g.apply(
      scope,
      "unpub-adr",
      [{ kind: "node", value: { id: "adr-1", entityType: "adr", version: 2, status: "superseded", title: "ADR-1" } }],
      sig,
    );
    assert.equal(unpub.outcome, "committed");
    const afterRole = await g.read(scope, { ids: ["node:role-1"], includeJustifications: true, limit: 10 }, sig);
    assert.equal(
      ((afterRole.items[0] as { fact?: { value?: { status?: string } } } | undefined)?.fact?.value)?.status,
      "needs-review",
    );
  });
});

test("fragmentRefs enforces nullable draft vs accepted ADR and old approval without refs fails until re-approved", async () => {
  const text = "Опирается на требование и решение.";
  const ev = { source: "repo", path: "README.md", commitSha: "abc1234", lineStart: 1, lineEnd: 1 };
  const doc = nodeRow("doc-1", "document", { fillMode: "deterministic", content: text, evidence: ev });
  const srcDigest = await sha256Hex(text);
  const reqDraft = nodeRow("req-1", "requirement", { status: null });
  const adrAccepted = nodeRow("adr-1", "adr", { status: "accepted" });
  const adrProposed = nodeRow("adr-1", "adr", { status: "proposed" });
  const role = nodeRow("role-1", "role", { status: "active", summary: text });

  // Nullable draft requirement MUST NOT pass
  const reqRefs = [{ targetId: "req-1", surface: "требование" }];
  const stmtReq = nodeRow("st-1", "statement", {
    acceptance: "proposed",
    freshness: "fresh",
    fragmentField: "summary",
    fragmentId: "summary",
    fragmentRefs: JSON.stringify(reqRefs),
    fragmentDigest: await fragmentDigestWithRefs(text, reqRefs),
  });
  const baseEdges = [
    edgeRow("st-1", "grounded-in", "doc-1", { evidence: { ...ev, digest: srcDigest } }),
    edgeRow("role-1", "has-statement", "st-1"),
  ];
  assert.equal(
    (await validateReferences(memTx([doc, reqDraft, role, stmtReq, ...baseEdges]), [role], policy, agentScope))[0]?.code,
    "invalid_target_ref",
  );

  // Accepted ADR passes; proposed ADR fails
  const adrRefs = [{ targetId: "adr-1", surface: "решение" }];
  const adrDigest = await fragmentDigestWithRefs(text, adrRefs);
  const stmtAdr = nodeRow("st-1", "statement", {
    version: 2,
    acceptance: "accepted",
    freshness: "fresh",
    text,
    fragmentField: "summary",
    fragmentId: "summary",
    fragmentRefs: JSON.stringify(adrRefs),
    fragmentDigest: adrDigest,
  });
  assert.equal(
    (await validateReferences(memTx([doc, adrProposed, role, stmtAdr, ...baseEdges]), [role], policy, agentScope))[0]?.code,
    "invalid_target_ref",
  );

  // Old approval stamped WITHOUT refs (text-only digest) fails when refs are added
  const oldApproval = {
    version: 2,
    sourceId: "doc-1",
    sourceKind: "file",
    sourceLocator: "file:repo|README.md|abc1234|1-1",
    sourceDigest: srcDigest,
    entityId: "role-1",
    fragmentField: "summary",
    fragmentId: "summary",
    fragmentDigest: await fragmentTextDigest(text),
    textDigest: await fragmentTextDigest(text),
  };
  const stmtOldApproved = nodeRow("st-1", "statement", {
    version: 2,
    acceptance: "accepted",
    freshness: "fresh",
    text,
    fragmentField: "summary",
    fragmentId: "summary",
    fragmentRefs: JSON.stringify(adrRefs),
    fragmentDigest: adrDigest,
  }, { ownerApproval: oldApproval });
  assert.equal(
    (await validateReferences(memTx([doc, adrAccepted, role, stmtOldApproved, ...baseEdges]), [role], policy, agentScope))[0]?.code,
    "unverified_evidence",
  );

  // Re-approving with the new refs digest succeeds
  const stmtReapproved = nodeRow("st-1", "statement", {
    version: 2,
    acceptance: "accepted",
    freshness: "fresh",
    text,
    fragmentField: "summary",
    fragmentId: "summary",
    fragmentRefs: JSON.stringify(adrRefs),
    fragmentDigest: adrDigest,
  }, { ownerApproval: { ...oldApproval, fragmentDigest: adrDigest } });
  assert.deepEqual(
    await validateReferences(memTx([doc, adrAccepted, role, stmtReapproved, ...baseEdges]), [role], policy, agentScope),
    [],
  );
});

test("redactFragmentRefsOnNodes strips unreadable targetId and surface from statement read surfaces", async () => {
  const secretNode = { id: "secret-1", entityType: "rule", status: "active" };
  const publicNode = { id: "pub-1", entityType: "role", status: "active" };
  const fakeAccess = {
    graph: {
      read: () =>
        Promise.resolve({
          items: [
            { kind: "node", value: secretNode },
            { kind: "node", value: publicNode },
          ],
        }),
    },
    scope: { graphId: "ws", subject: "reader", revision: "1" },
    signal: new AbortController().signal,
    context: {
      describeWorkspaceReads: () => [{ name: "role.get" }],
    },
    now: () => EPOCH,
  };
  const [redacted] = await redactFragmentRefsOnNodes(fakeAccess as never, [
    {
      id: "st-1",
      fragmentRefs: JSON.stringify([
        { targetId: "secret-1", surface: "секретное правило" },
        { targetId: "pub-1", surface: "публичная роль" },
      ]),
    },
  ]);
  const out = String(redacted?.["fragmentRefs"] ?? "");
  assert.ok(!out.includes("secret-1"));
  assert.ok(!out.includes("секретное правило"));
  assert.ok(out.includes("pub-1"));
  assert.ok(out.includes("публичная роль"));
});

test("ui.inline-content preserves Markdown and addresses repeated surfaces without deduping by href", () => {
  const comps: Record<string, (props: Record<string, unknown>) => ReactElement | null> = {
    "ui.button": (props) => ButtonPlugin({ context: ctx as never, props: props as unknown as UiButtonProps }),
    "ui.inline-content": (props) =>
      InlineContentPlugin({ context: ctx as never, props: props as unknown as UiInlineContentProps }),
  };
  const ctx = {
    instanceId: "test",
    componentId: "ui.inline-content",
    hasReactComponent: (name: string) => Object.hasOwn(comps, name),
    component: (name: string) => comps[name] ?? (() => null),
    operations: [],
    signal: new AbortController().signal,
  } as unknown as UiComponentContext;

  const html = renderToStaticMarkup(
    createElement(InlineContentPlugin, {
      context: ctx,
      props: {
        source: "**Редактор** проверяет `API`, затем Редактор публикует.",
        as: "p",
        mentions: [
          {
            id: "role-1",
            entityKind: "org.role",
            href: "#object/org.role/role-1",
            label: "Редактор 1",
            surface: "Редактор",
            occurrence: 0,
          },
          {
            id: "role-1",
            entityKind: "org.role",
            href: "#object/org.role/role-1",
            label: "Редактор 1",
            surface: "Редактор",
            occurrence: 1,
          },
        ],
      },
    } as never),
  );
  assert.ok(html.includes("<strong"));
  assert.ok(html.includes("<code"));
  assert.equal((html.match(/data-target="role-1"/g) ?? []).length, 2);
  assert.ok(html.includes('data-occurrence="0"'));
  assert.ok(html.includes('data-occurrence="1"'));
});

test("statement.get/list/page/detail omit fragmentRefs to unpublished targets after publication revoke", async () => {
  const sig = new AbortController().signal;
  const ownerAudit = {
    actor: { id: "owner", kind: "user", name: "Owner" },
    via: "web",
    effectivePrincipal: { id: "owner", revision: "1", scope: { permissions: ["workspace.owner"] } },
  } as Audit;
  const scope: Scope = { graphId: "ws-unpub", subject: "owner", revision: "1", audit: ownerAudit };
  const docText = "ADR rule defines access policy.";
  const docEv = { source: "repo", path: "README.md", commitSha: "a".repeat(40), lineStart: 1, lineEnd: 1 };
  const docDigest = await sha256Hex(docText);
  const refs = [
    { targetId: "adr-1", surface: "ADR-1" },
    { targetId: "role-1", surface: "Редактор" },
    { targetId: "svc-1", surface: "Сервис" },
    { targetId: "role-null", surface: "Черновик" },
  ];
  const stmtNode = {
    id: "st-1",
    entityType: "statement",
    name: "st-1",
    title: "st-1",
    page: "role",
    section: null,
    order: 0,
    text: "ADR-1 и Редактор и Сервис и Черновик",
    language: "ru",
    author: "owner",
    authorKind: "human",
    availability: "available",
    support: "supported",
    acceptance: "accepted",
    freshness: "fresh",
    staleReason: null,
    version: 1,
    createdAt: EPOCH,
    updatedAt: EPOCH,
    updatedBy: "owner",
    fragmentRefs: JSON.stringify(refs),
  };
  const descriptors = [
    { name: "adr.get", entityType: "adr" },
    { name: "adr.list", entityType: "adr", collection: { fieldKeys: ["status"] } },
    { name: "role.get", entityType: "role" },
    { name: "role.list", entityType: "role", collection: { fieldKeys: ["status"] } },
    { name: "service.get", entityType: "service" },
    { name: "service.list", entityType: "service", collection: { fieldKeys: ["name"] } },
    { name: "document.get", entityType: "document" },
  ];
  const policy: NodeWritePolicy = (n) => {
    const base = {
      referenceFields: [],
      registeredTarget: () => true,
      requiredRelations: [],
    };
    if (n["entityType"] === "adr") return { ...base, published: n["status"] === "accepted" };
    if (n["entityType"] === "role") return { ...base, published: n["status"] === "active" };
    if (n["entityType"] === "service") return { ...base, published: true };
    return undefined;
  };
  const plugins = [
    createMemoryGraphStorage(),
    createGraph(() => true, policy),
    createEntityStatement({ resolveScope: () => scope, now: () => EPOCH }),
  ];
  const grants = Object.fromEntries(
    plugins.map(({ manifest: m }) => [m.id, { read: m.requires, provide: m.provides }]),
  );
  const k = createKernel({
    plugins,
    grants,
    inspectExtensions: ({ name }) => (name === entityStatement.name ? entityExtensions : undefined),
  });
  await k.start();
  try {
    await k.use(graph, async (g) => {
      const seed = await g.apply(
        scope,
        "seed",
        [
          {
            kind: "node",
            value: { id: "doc-1", entityType: "document", fillMode: "deterministic", content: docText, evidence: docEv },
          },
          { kind: "node", value: { id: "adr-1", entityType: "adr", title: "ADR-1", status: "accepted" } },
          { kind: "node", value: { id: "role-1", entityType: "role", title: "Role 1", status: "active" } },
          { kind: "node", value: { id: "role-null", entityType: "role", title: "Null role", status: null } },
          { kind: "node", value: { id: "svc-1", entityType: "service", title: "Service 1" } },
          { kind: "node", value: stmtNode },
          {
            kind: "edge",
            value: {
              id: "g-1",
              relationType: "grounded-in",
              fromId: "st-1",
              toId: "doc-1",
              active: true,
              evidence: { ...docEv, digest: docDigest },
            },
          },
        ],
        sig,
      );
      assert.equal(seed.outcome, "committed");

      const ctx = {
        workspaceId: scope.graphId,
        principal: { id: "owner", types: ["*"] },
        revision: "1",
        signal: sig,
        describeWorkspaceReads: (names: readonly string[]) => descriptors.filter((d) => names.includes(d.name)),
      };
      const access = { graph: g, scope, signal: sig, context: ctx as never, now: () => EPOCH };

      type OutEdge = { relationType?: string; toId?: string; targetTitle?: string };
      const aboutTargets = (edges: readonly OutEdge[]) =>
        edges.filter((e) => e.relationType === "about").map((e) => e.toId).sort();

      // Before unpublishing: accepted ADR, active role, and status-less service are kept; null-status role is omitted
      const beforeGet = (await statementGet(access, { id: "st-1" })) as {
        entity: { fragmentRefs?: string | null };
        outgoing: OutEdge[];
      };
      const beforeIds = (JSON.parse(String(beforeGet.entity.fragmentRefs ?? "[]")) as { targetId: string }[]).map(
        (r) => r.targetId,
      );
      assert.deepEqual(beforeIds, ["adr-1", "role-1", "svc-1"]);
      assert.deepEqual(aboutTargets(beforeGet.outgoing), ["adr-1", "role-1", "svc-1"]);

      // Unpublish ADR-1 and Role-1; invalidation marks statement stale
      const revoke = await g.apply(
        scope,
        "unpublish",
        [
          { kind: "node", value: { id: "adr-1", entityType: "adr", title: "ADR-1", status: "superseded" } },
          { kind: "node", value: { id: "role-1", entityType: "role", title: "Role 1", status: "draft" } },
        ],
        sig,
      );
      assert.equal(revoke.outcome, "committed");

      // Raw graph storage still retains active about edges for internal invalidation
      const rawSnap = await g.read(scope, { edgeEndpointId: "st-1", includeJustifications: true, limit: 50 }, sig);
      const storedEdges = rawSnap.items
        .map((r) => (r as { fact?: { kind?: string; value?: Record<string, unknown> } }).fact)
        .flatMap((f) => (f?.kind === "edge" && f.value?.["active"] === true ? [f.value] : []));
      const rawAboutTargets = storedEdges
        .filter((v) => v["relationType"] === "about")
        .map((v) => v["toId"])
        .sort();
      assert.deepEqual(rawAboutTargets, ["adr-1", "role-1", "role-null", "svc-1"]);

      const readList = await k.use(entityStatement, async (st) => {
        const listOp = st.operations.find((op) => op.name === "statement.list")!;
        return (await listOp.handler({}, ctx as never)) as {
          items: { fragmentRefs?: string | null; freshness?: string }[];
        };
      });
      const listItem = readList.items[0];
      assert.equal(listItem?.freshness, "stale");
      assert.deepEqual(
        (JSON.parse(String(listItem?.fragmentRefs ?? "[]")) as { targetId: string }[]).map((r) => r.targetId),
        ["svc-1"],
      );

      const afterGet = (await statementGet(access, { id: "st-1" })) as {
        entity: { fragmentRefs?: string | null; freshness?: string };
        outgoing: OutEdge[];
      };
      assert.equal(afterGet.entity.freshness, "stale");
      assert.deepEqual(
        (JSON.parse(String(afterGet.entity.fragmentRefs ?? "[]")) as { targetId: string }[]).map((r) => r.targetId),
        ["svc-1"],
      );
      assert.deepEqual(aboutTargets(afterGet.outgoing), ["svc-1"]);
      assert.ok(afterGet.outgoing.some((e) => e.relationType === "grounded-in" && e.toId === "doc-1"));
      const afterGetJson = JSON.stringify({ entity: { ...afterGet.entity, text: undefined }, outgoing: afterGet.outgoing });
      for (const leaked of ["adr-1", "role-1", "role-null", "ADR-1", "Role 1", "Null role"]) {
        assert.ok(!afterGetJson.includes(leaked), `unexpected leak of ${leaked} in statement.get response`);
      }

      const afterFullPage = (await statementPage(access, { page: "role", includeRelations: true })) as {
        items: { entity: { fragmentRefs?: string | null }; outgoing: OutEdge[] }[];
      };
      assert.deepEqual(aboutTargets(afterFullPage.items[0]?.outgoing ?? []), ["svc-1"]);

      const afterThin = (await statementPage(access, { page: "role", includeRelations: false })) as {
        items: { entity: { fragmentRefs?: string | null } }[];
      };
      assert.deepEqual(
        (JSON.parse(String(afterThin.items[0]?.entity.fragmentRefs ?? "[]")) as { targetId: string }[]).map(
          (r) => r.targetId,
        ),
        ["svc-1"],
      );


      const [afterDetail] = await details(access, [
        { node: { ...stmtNode, freshness: "stale" } as never, edges: storedEdges as never },
      ]);
      assert.deepEqual(
        (JSON.parse(String(afterDetail?.entity["fragmentRefs"] ?? "[]")) as { targetId: string }[]).map(
          (r) => r.targetId,
        ),
        ["svc-1"],
      );
      assert.deepEqual(aboutTargets((afterDetail?.outgoing ?? []) as OutEdge[]), ["svc-1"]);
    });
  } finally {
    await k.stop();
  }
});
