import assert from "node:assert/strict";
import { test } from "bun:test";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { extractFieldRules } from "../packages/contracts/object/src/index.ts";
import {
  provenanceProps,
  readProvenance,
  type UiComponentContext,
  type UiObjectModel,
} from "../packages/contracts/ui/src/index.ts";
import { formatVerifiedAt } from "../plugins/ui/provenance-badge/src/provenance.ts";
import { AroundRelations } from "../plugins/page/object/src/around.tsx";
import { PropertiesRegion, RelationsRegion } from "../plugins/page/object/src/regions.tsx";

function makeContext(overrides: Partial<UiComponentContext> = {}): UiComponentContext {
  const components = new Map<string, (props: Record<string, unknown>) => ReactNode>([
    [
      "ui.definition-list",
      (p) =>
        createElement(
          "dl",
          null,
          ((p.items as { id: string; label: string; value: string }[]) ?? []).map((it) =>
            createElement("div", { key: it.id, "data-field": it.id }, `${it.label}:${it.value}`),
          ),
        ),
    ],
    [
      "ui.disclosure",
      (p) =>
        createElement(
          "details",
          { "data-disclosure": String(p.label ?? "") },
          createElement("summary", null, String(p.label ?? "")),
          p.children as ReactNode,
        ),
    ],
    ["ui.badge", (p) => createElement("span", { "data-badge": "1" }, p.children as ReactNode)],
    ["ui.button", (p) => createElement("button", { type: "button", "data-button": "1" }, p.children as ReactNode)],
    [
      "ui.diagram-frame",
      (p) =>
        createElement("div", {
          "data-diagram-frame": String(p.format ?? ""),
          "data-source": String(p.source ?? ""),
        }),
    ],
  ]);

  return {
    instanceId: "test-object",
    componentId: "page.object",
    signal: new AbortController().signal,
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    operations: [
      {
        name: "file.list",
        owner: "file",
        description: "List files",
        entityKind: "code.file",
        collection: {
          space: "Entities",
          label: "Files",
          columns: ["path"],
          locales: { en: { "rel-contains:forward": "Contains" }, ru: { "rel-contains:forward": "Содержит" } },
        },
      },
    ],
    invoke: () => Promise.resolve({}),
    hasReactComponent: (id) => components.has(id),
    component: ((id: string) => components.get(id) ?? (() => null)) as UiComponentContext["component"],
    ...overrides,
  };
}

void test("provenanceProps hides empty/system objects and reads nested provenance", () => {
  assert.equal(provenanceProps({ id: "repo-1", name: "madarch" }), undefined);
  assert.equal(provenanceProps({ source: "", commit: "   ", verifiedAt: "" }), undefined);
  assert.equal(provenanceProps({ provenance: { source: "", commit: null } }), undefined);
  assert.deepEqual(
    provenanceProps({
      id: "repo-1",
      source: "",
      provenance: { source: "git", commit: "abc123", verifiedAt: "2026-12-20T00:00:00Z" },
    }),
    { source: "git", commit: "abc123", verifiedAt: "2026-12-20T00:00:00Z" },
  );
  assert.deepEqual(
    provenanceProps({
      id: "file-1",
      commitSha: "deadbeef123456",
      verifiedAt: "2026-12-24T13:11:18.933Z",
      evidence: { source: "git-repo", commitSha: "53e09a87732d", verifiedAt: "2026-12-24T13:11:18.933Z" },
    }),
    { source: "git-repo", commit: "53e09a87732d", verifiedAt: "2026-12-24T13:11:18.933Z" },
  );
});

void test("readProvenance reads evidence.source and commitSha", () => {
  assert.deepEqual(
    readProvenance([
      {
        source: "",
        commitSha: "fallback123",
        evidence: { source: "git-repo", commitSha: "53e09a87732d", verifiedAt: "2026-12-24T13:11:18.933Z" },
      },
    ]),
    {
      source: "git-repo",
      commit: "53e09a87732d",
      verifiedAt: "2026-12-24T13:11:18.933Z",
      freshness: "",
      term: "",
      definition: "",
    },
  );
});

void test("formatVerifiedAt formats ISO timestamps into human-readable text", () => {
  assert.equal(formatVerifiedAt(""), "");
  const formatted = formatVerifiedAt("2026-12-20T00:00:00Z");
  assert.ok(formatted.includes("2026"));
  assert.notEqual(formatted, "2026-12-20T00:00:00Z");
  assert.equal(formatVerifiedAt("not-a-date"), "not-a-date");
});

void test("PropertiesRegion collapses technical fields behind ui.disclosure", () => {
  const rules = extractFieldRules({
    fieldRules: {
      name: { type: "text" },
      internal_hash: { type: "text", technical: true },
    },
  });
  const model: UiObjectModel = {
    ref: { entityKind: "code.repository", id: "repo-1" },
    owner: "repository",
    revision: 1,
    schema: {
      entityType: "repository",
      kind: "code.repository",
      titleField: "title",
      fieldRules: rules,
      bodyFields: [],
      acceptsBlocks: false,
    },
    title: "madarch",
    properties: { name: "madarch", internal_hash: "sha256:abc" },
    body: [],
    relations: [],
  };
  const ctx = makeContext();
  const binding = {
    owner: "repository",
    entityKind: "code.repository",
    listOperation: "repository.list",
    canUpdate: false,
    schemaOperation: "repository.schema",
    detail: { operation: "repository.get", idField: "id", inputField: "id" },
    collection: { space: "Entities", label: "Repositories", columns: ["name"] },
  };
  const html = renderToStaticMarkup(createElement(PropertiesRegion, { context: ctx, model, binding }));
  assert.match(html, /data-field="name"/);
  assert.match(html, /data-region="technical-properties"/);
  assert.match(html, /<details[^>]*data-disclosure=/);
  assert.doesNotMatch(html, /<details[^>]*\bopen\b/);
  assert.match(html, /data-field="internal_hash"/);
});

void test("AroundRelations groups relations with counts, paginates, renders diagram, and hides empty", () => {
  const ctx = makeContext();
  const emptyModel: UiObjectModel = {
    ref: { entityKind: "code.repository", id: "repo-1" },
    owner: "repository",
    revision: 1,
    schema: {
      entityType: "repository",
      kind: "code.repository",
      titleField: "name",
      fieldRules: {},
      bodyFields: [],
      acceptsBlocks: false,
    },
    title: "madarch",
    properties: {},
    body: [],
    relations: [],
  };
  assert.equal(renderToStaticMarkup(createElement(RelationsRegion, { context: ctx, model: emptyModel })), "");

  const relations = Array.from({ length: 45 }, (_, i) => ({
    direction: "out" as const,
    key: "contains",
    target: { entityKind: "code.file", id: `file-${String(i)}` },
    label: `src/file-${String(i)}.ts`,
  }));
  const fullModel: UiObjectModel = { ...emptyModel, relations };
  const html = renderToStaticMarkup(
    createElement(AroundRelations, { context: ctx, model: fullModel, headingClass: "h2" }),
  );
  assert.match(html, /data-around="1"/);
  assert.match(html, /data-around-count="45"/);
  assert.match(html, /Files · 45/);
  assert.match(html, /data-diagram-frame="mermaid"/);
  assert.match(html, /center --&gt; g0/);
  assert.match(html, /file-0\.ts/);
  assert.match(html, /file-19\.ts/);
  assert.doesNotMatch(html, /file-20\.ts/);
  assert.match(html, /25/);
});
