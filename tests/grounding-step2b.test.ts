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
import { resolveGroundingPolicy } from "../packages/entity-runtime/src/grounding.ts";
import { validateReferences, type NodeWritePolicy } from "../plugins/data/graph/src/evidence.ts";
import {
  collectGroundingInvalidations,
  fragmentDigestWithRefs,
  fragmentTextDigest,
  parseFragmentRefs,
  sha256Hex,
} from "../plugins/data/graph/src/grounding.ts";
import { schema as roleSchema } from "../plugins/entity/role/src/schema.ts";
import { FragmentInspector } from "../plugins/page/object/src/fragment-inspector.tsx";
import { BodyRegion } from "../plugins/page/object/src/regions.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import DisclosurePlugin from "../plugins/ui/disclosure/src/browser.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";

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

const agentAudit = {
  actor: { id: "agent-1", kind: "agent" },
  effectivePrincipal: { id: "agent-1", kind: "agent", scope: { permissions: [] } },
  via: "automation:fill",
} as unknown as Audit;
const agentScope: Scope = { graphId: "g1", subject: "agent-1", revision: "1", audit: agentAudit };

const policy: NodeWritePolicy = (node) =>
  node["entityType"] === "role"
    ? {
        ...resolveGroundingPolicy(roleSchema, node),
        registeredTarget: () => true,
        requiredRelations: [],
      }
    : undefined;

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
