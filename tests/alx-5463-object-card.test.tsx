import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { createRoot } from "react-dom/client";
import { act, createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { extractFieldRules } from "../packages/contracts/object/src/index.ts";
import {
  parseTarget,
  provenanceProps,
  readProvenance,
  type UiComponentContext,
  type UiObjectModel,
} from "../packages/contracts/ui/src/index.ts";
import Relations from "../plugins/ui/relations/src/browser.tsx";
import Button from "../plugins/ui/button/src/browser.tsx";
import { formatVerifiedAt } from "../plugins/ui/provenance-badge/src/provenance.ts";
import { AroundRelations, groupListHref } from "../plugins/page/object/src/around.tsx";
import { parseRelations } from "../plugins/page/object/src/relations.ts";
import { relationLabel } from "../plugins/page/object/src/messages.ts";
import { PropertiesRegion, RelationsRegion } from "../plugins/page/object/src/regions.tsx";
import type { ObjectEditActions } from "../plugins/page/object/src/edit-actions.tsx";
import { schema as personSchema } from "../plugins/entity/person/src/schema.ts";
import presetEn from "../plugins/preset/product-management/locales/en.json";
import presetRu from "../plugins/preset/product-management/locales/ru.json";

const label = (value: ReactNode) => (typeof value === "string" ? value : "");

type CardStubProps = Partial<{
  items: { id: string; label: string; value: ReactNode }[];
  label: ReactNode;
  children: ReactNode;
  title: string;
  actions: ReactNode;
  href: string;
  copyValue: string;
  onClick: () => void;
  disabled: boolean;
  "data-testid": string;
  "aria-expanded": boolean;
  full: string;
  value: string;
  testId: string;
  iconOnly: boolean;
  format: string;
  source: string;
}>;

const components = new Map<string, (props: CardStubProps) => ReactNode>([
  [
    "ui.definition-list",
    (p) =>
      createElement(
        "dl",
        null,
        (p.items ?? []).map((it) => createElement("div", { key: it.id, "data-field": it.id }, it.label, ":", it.value)),
      ),
  ],
  [
    "ui.disclosure",
    (p) =>
      createElement(
        "details",
        { "data-disclosure": label(p.label) },
        createElement("summary", null, label(p.label)),
        p.children,
      ),
  ],
  ["ui.page-header", (p) => createElement("header", null, label(p.title), p.actions)],
  ["ui.input", (p) => createElement("input", p)],
  ["ui.badge", (p) => createElement("span", { "data-badge": "1" }, p.children)],
  [
    "ui.button",
    (p) =>
      createElement(
        p.href ? "a" : "button",
        {
          ...(p.href ? { href: label(p.href) } : { type: "button" }),
          "data-button": "1",
          "data-copy-value": p.copyValue,
          onClick: p.onClick,
          disabled: p.disabled,
          "data-testid": p["data-testid"],
          title: p.title,
          ...(p["aria-expanded"] !== undefined ? { "aria-expanded": p["aria-expanded"] ? "true" : "false" } : {}),
        },
        p.children,
      ),
  ],
  [
    "ui.copy-key",
    (p) => {
      const button = createElement("button", {
        type: "button",
        "data-button": "1",
        "data-copy-value": p.full ?? p.value,
        "data-testid": p.testId ?? `copy-key-${label(p.value)}`,
      });
      return p.iconOnly ? button : createElement("span", { "data-copy-key": label(p.value) }, label(p.value), button);
    },
  ],
  ["ui.relations", () => createElement("div", { "data-ui-relations": "mounted" })],
  [
    "ui.diagram-frame",
    (p) =>
      createElement("div", {
        "data-diagram-frame": label(p.format),
        "data-source": label(p.source),
      }),
  ],
]);

function makeContext(overrides: Partial<UiComponentContext> = {}): UiComponentContext {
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

test("provenanceProps hides empty/system objects and reads nested provenance", () => {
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

test("readProvenance reads evidence.source and commitSha", () => {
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

test("formatVerifiedAt formats ISO timestamps into human-readable text", () => {
  assert.equal(formatVerifiedAt(""), "");
  const formatted = formatVerifiedAt("2026-12-20T00:00:00Z");
  assert.ok(formatted.includes("2026"));
  assert.notEqual(formatted, "2026-12-20T00:00:00Z");
  assert.equal(formatVerifiedAt("not-a-date"), "not-a-date");
});

function technicalModel(): UiObjectModel {
  const rules = extractFieldRules({
    fieldRules: {
      name: { type: "text" },
      internal_hash: { type: "text", technical: true },
      uid: { type: "text", technical: true },
    },
  });
  return {
    ref: { entityKind: "code.repository", id: "repo-1" },
    owner: "repository",
    revision: 1,
    schema: {
      entityType: "repository",
      kind: "code.repository",
      titleField: "title",
      fieldRules: rules,
      keyFields: ["uid"],
      bodyFields: [],
      acceptsBlocks: false,
    },
    title: "madarch",
    properties: { name: "madarch", internal_hash: "sha256:abc", uid: "team-user-42" },
    body: [],
    relations: [],
  };
}

test("PropertiesRegion collapses technical fields behind ui.disclosure", () => {
  const model = technicalModel();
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
  assert.match(html, /data-field="uid"[^>]*>.*data-copy-value="team-user-42"/);
  assert.doesNotMatch(html, /data-copy-value="sha256:abc"/);
});

function emptyRepository(): UiObjectModel {
  return {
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
}

test("AroundRelations groups relations with counts and paginates without rendering a diagram", () => {
  const ctx = makeContext();
  const emptyModel = emptyRepository();

  const relations = Array.from({ length: 45 }, (_, i) => ({
    direction: "out" as const,
    key: "contains",
    target: { entityKind: "code.file", id: `file-${String(i)}` },
    label: `src/file-${String(i)}.ts`,
  }));
  const fullModel: UiObjectModel = { ...emptyModel, relations };
  const html = renderToStaticMarkup(createElement(AroundRelations, { context: ctx, model: fullModel }));
  assert.match(html, /data-around="1"/);
  assert.match(html, /data-around-count="45"/);
  assert.match(html, /data-badge="1">Files<\/span>/);
  assert.doesNotMatch(html, /<details/);
  assert.doesNotMatch(html, /data-around-diagram="1"/);
  assert.match(html, /file-0\.ts/);
  assert.match(html, /file-19\.ts/);
  assert.doesNotMatch(html, /file-20\.ts/);
  assert.match(html, /25/);

  const queryHrefs = new Map([["file.list", "#object/core.query/q-files"]]);
  const withLink = renderToStaticMarkup(createElement(AroundRelations, { context: ctx, model: fullModel, queryHrefs }));
  assert.match(withLink, /data-testid="around-list-link"/);
  assert.match(withLink, /Files · 45/);
  assert.match(withLink, /related-id=repo-1/);
  const group = { entityKind: "code.file", relationKey: "contains", direction: "out" } as const;
  assert.deepEqual(parseTarget(groupListHref(ctx, queryHrefs, fullModel.ref, group) ?? ""), {
    kind: "object",
    ref: { entityKind: "core.query", id: "q-files" },
    relationScope: { origin: fullModel.ref, key: "contains", direction: "out" },
  });
});

test("AroundRelations renders all four sections and uses direction in declarations", () => {
  const base = emptyRepository();
  const model: UiObjectModel = {
    ...base,
    schema: {
      ...base.schema,
      relationSections: { "in:contains": "implementation", "out:references": "mentions" },
    },
    relations: (
      [
        ["out", "references", "Mention target"],
        ["in", "references", "Backlink target"],
        ["in", "contains", "Implementation target"],
        ["out", "contains", "Context target"],
      ] as const
    ).map(([direction, key, label], i) => ({
      direction,
      key,
      label,
      target: { entityKind: "code.file", id: `file-${String(i)}` },
    })),
  };
  const context = makeContext({
    component: ((id: string) =>
      id === "ui.page-header"
        ? (p: { title: ReactNode }) => createElement("h2", null, label(p.title))
        : (components.get(id) ?? (() => null))) as UiComponentContext["component"],
  });
  const html = renderToStaticMarkup(createElement(AroundRelations, { context, model }));
  assert.match(
    html,
    /<h2>Context<\/h2>.*Context target.*<h2>Implementation and verification<\/h2>.*Implementation target.*<h2>Backlinks<\/h2>.*Backlink target.*<h2>Mentioned in<\/h2>.*Mention target/,
  );
});

function editorActions(model: UiObjectModel): ObjectEditActions {
  return {
    loaded: {
      model,
      binding: {
        owner: "repository",
        entityKind: "code.repository",
        listOperation: "repository.list",
        canUpdate: false,
        schemaOperation: "repository.schema",
        detail: { operation: "repository.get", idField: "id", inputField: "id" },
        collection: { space: "Entities", label: "Repositories", columns: ["name"] },
      },
      prefix: "repository",
      rawEntity: { id: "repo-1" },
      rawSchema: {},
      outgoing: [{ id: "e1", relationType: "contains", fromId: "repo-1", toId: "file-0" }],
      incoming: [],
      translation: {
        status: "none",
        contentLanguage: "",
        overlayRevision: 0,
        translatableFields: [],
        rawEntries: {},
        freshFields: [],
        staleFields: [],
      },
    },
    canEdit: false,
    canEditObject: false,
    canWriteTranslation: false,
    editing: false,
    onToggleEdit: () => undefined,
    onCloseEdit: () => undefined,
    onChanged: () => undefined,
  };
}

test("RelationsRegion does not eagerly mount ui.relations on first open", () => {
  let mounted = 0;
  const ctx = makeContext();
  const origComponent = ctx.component;
  const trackedCtx = makeContext({
    operations: [...ctx.operations, { name: "repository.relation.unlink", owner: "repository", description: "Unlink" }],
    component: ((id: string) => {
      if (id === "ui.relations") {
        return () => {
          mounted += 1;
          return createElement("div", { "data-ui-relations": "mounted" });
        };
      }
      return origComponent(id);
    }) as UiComponentContext["component"],
  });
  const model: UiObjectModel = {
    ...emptyRepository(),
    relations: [
      { direction: "out", key: "contains", target: { entityKind: "code.file", id: "file-0" }, label: "src/index.ts" },
    ],
  };
  const actions = editorActions(model);
  const html = renderToStaticMarkup(createElement(RelationsRegion, { context: trackedCtx, model, actions }));
  assert.equal(mounted, 0);
  assert.doesNotMatch(html, /data-ui-relations="mounted"/);
  assert.match(html, /\+ Link/);
  assert.match(html, /aria-expanded="false"/);
});

test("authoredBy inverse label resolves from preset dictionary and person.uid is technical", () => {
  const preset = {
    namespace: "preset.product-management",
    locales: { en: presetEn, ru: presetRu },
  };
  const label = relationLabel("authoredBy", "inverse", new Map(), preset);
  assert.notEqual(label, "authoredBy");
  assert.equal(personSchema.fields.uid.technical, true);
});

test("Around derives targets from real edge endpoint IDs without per-record lookups", () => {
  const ctx = makeContext();
  const detail = { operation: "file.get", idField: "id", inputField: "id", incomingField: "incoming" };
  const operations = [
    {
      name: "file.list",
      owner: "file",
      entityKind: "code.file",
      description: "List",
      collection: { space: "Code", label: "Files", columns: [], schemaOperation: "file.schema", detail },
    },
    { name: "file.get", owner: "file", entityKind: "code.file", description: "Get" },
    { name: "file.schema", owner: "file", entityKind: "code.file", description: "Schema" },
  ];
  const response = {
    incoming: [{ id: "edge-1", relationType: "contains", active: true, fromId: "file-123", toId: "repo-1" }],
  };
  assert.deepEqual(parseRelations(response, detail, operations), [
    { direction: "in", key: "contains", target: { entityKind: "code.file", id: "file-123" }, label: "file-123" },
  ]);
  assert.deepEqual(parseRelations(response, detail, ctx.operations), []);
});

const waitForEffects = () => new Promise((resolve) => setTimeout(resolve, 65));

function relationTestContext(requests: string[]): UiComponentContext {
  const base = makeContext();
  return makeContext({
    component: ((id: string) =>
      id === "ui.card"
        ? (p: { content: ReactNode }) => createElement("article", null, p.content)
        : id === "ui.choice-menu"
          ? (p: { onChange: (value: string) => void }) =>
              createElement(
                "button",
                {
                  onClick: () => {
                    p.onChange("unlink");
                  },
                },
                "⋯",
              )
          : base.component(id)) as UiComponentContext["component"],
    operations: [
      {
        name: "file.list",
        owner: "file",
        description: "List",
        entityKind: "code.file",
        collection: {
          space: "Code",
          label: "Files",
          columns: ["title"],
          schemaOperation: "file.schema",
          detail: { operation: "file.get", inputField: "id", idField: "id" },
        },
      },
      { name: "file.schema", owner: "file", description: "Schema", entityKind: "code.file" },
      { name: "file.get", owner: "file", description: "Get", entityKind: "code.file" },
    ],
    hasReactComponent: (id) => id === "ui.choice-menu" || base.hasReactComponent?.(id) === true,
    invoke: (_op, input) => {
      const { id } = input as { id: string };
      requests.push(id);
      return Promise.resolve({ id, title: id });
    },
  });
}

function mountLargeEditor(context: UiComponentContext) {
  const edges = Array.from({ length: 2753 }, (_, index) => ({
    id: `edge-${String(index)}`,
    targetId: `file-${String(index)}`,
    relationType: "contains",
  }));
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  function render() {
    act(() => {
      root.render(
        createElement(Relations, {
          context,
          props: {
            outgoingEdges: [...edges],
            canUnlink: true,
            hideEmpty: true,
            onUnlink: (edge: (typeof edges)[number]) => {
              const index = edges.findIndex(({ id }) => id === edge.id);
              edges.splice(index, 1);
              render();
            },
          },
        }),
      );
    });
  }
  return { edges, host, root, render };
}

test("editor resolves only visible links on opening, show more and unlink", async () => {
  if (typeof document === "undefined") GlobalRegistrator.register();
  const requests: string[] = [];
  const context = relationTestContext(requests);
  const { edges, host, root, render } = mountLargeEditor(context);
  try {
    render();
    await waitForEffects();
    assert.deepEqual(new Set(requests), new Set(edges.slice(0, 20).map(({ targetId }) => targetId)));
    const next = [...host.querySelectorAll("button")].find((node) => node.textContent.startsWith("Show more"));
    assert.ok(next instanceof HTMLElement);
    next.click();
    await waitForEffects();
    assert.deepEqual(
      requests.slice(20),
      edges.slice(20, 40).map(({ targetId }) => targetId),
    );
    const unlink = [...host.querySelectorAll("button")].find((node) => node.textContent === "⋯");
    assert.ok(unlink instanceof HTMLElement);
    unlink.click();
    await waitForEffects();
    assert.equal(edges.length, 2752);
    assert.deepEqual(requests.slice(40), [edges[39]?.targetId]);
    assert.equal(host.querySelectorAll("li").length, 40);
  } finally {
    root.unmount();
    host.remove();
  }
});

test("shared UI button writes the technical identifier to the clipboard", async () => {
  if (typeof document === "undefined") GlobalRegistrator.register();
  const writes: string[] = [];
  const prior = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: (value: string) => {
        writes.push(value);
        return Promise.resolve();
      },
    },
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    root.render(
      createElement(Button, { context: makeContext(), props: { copyValue: "team-user-42", "aria-label": "Copy uid" } }),
    );
    await waitForEffects();
    const button = host.querySelector("button");
    assert.ok(button);
    button.click();
    assert.deepEqual(writes, ["team-user-42"]);
  } finally {
    root.unmount();
    host.remove();
    if (prior) Object.defineProperty(navigator, "clipboard", prior);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

test("base object card renders the relation diagram at the end of the document only when related", async () => {
  const { BaseLayoutView } = await import("../plugins/page/object/src/layout-renderer.tsx");
  const binding = {
    owner: "repository",
    entityKind: "code.repository",
    listOperation: "repository.list",
    canUpdate: false,
    schemaOperation: "repository.schema",
    detail: { operation: "repository.get", idField: "id", inputField: "id" },
    collection: { space: "Entities", label: "Repositories", columns: ["name"] },
  };
  const baseContext = makeContext();
  const context = makeContext({
    component: ((id: string) =>
      id === "ui.entity-page"
        ? (p: Record<string, ReactNode>) =>
            createElement(
              "article",
              null,
              createElement("main", null, p.document),
              createElement("aside", null, p.relations),
            )
        : baseContext.component(id)) as UiComponentContext["component"],
  });
  const empty = emptyRepository();
  const render = (model: UiObjectModel) =>
    renderToStaticMarkup(createElement(BaseLayoutView, { context, model, binding, role: undefined }));
  assert.doesNotMatch(render(empty), /data-around-diagram|Relation graph/);
  const html = render({
    ...empty,
    relations: [
      { direction: "out", key: "contains", target: { entityKind: "code.file", id: "file-1" }, label: "src/entry.ts" },
    ],
  });
  assert.match(
    html,
    /<main>.*data-diagram-frame="mermaid"[^>]*data-source="[^"]*src\/entry\.ts[^>]*><\/div><\/div><\/main>/,
  );
  assert.match(html, /<aside>(?:(?!data-around-diagram)[\s\S])*Relation graph/);
});
