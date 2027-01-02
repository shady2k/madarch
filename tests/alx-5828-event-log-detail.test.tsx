import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { SharedReact } from "./ui-platform-widgets.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { graphStorage } from "../packages/contracts/graph/src/index.ts";
import { installLocalization, localization, type Localization } from "../packages/contracts/i18n/src/index.ts";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import AlertPlugin from "../plugins/ui/alert/src/browser.tsx";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import CardPlugin from "../plugins/ui/card/src/browser.tsx";
import CodeFramePlugin from "../plugins/ui/code-frame/src/browser.tsx";
import CopyKeyPlugin from "../plugins/ui/copy-key/src/browser.tsx";
import DefinitionListPlugin from "../plugins/ui/definition-list/src/browser.tsx";
import DisclosurePlugin from "../plugins/ui/disclosure/src/browser.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";
import PageLoadingPlugin from "../plugins/ui/page-loading/src/browser.tsx";
import { EventDetail } from "../plugins/page/logs/src/event-detail.tsx";
import { eventHeading, toFeedItem, type EventItem } from "../plugins/page/logs/src/event-row.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const makeLocale = (language: string): Localization => ({
  language: () => language,
  languages: () => [language],
  select: () => undefined,
  subscribe: () => () => undefined,
  translate: (_namespace, dicts, key, vars) => {
    const raw = dicts[language]?.[key] ?? dicts.en?.[key] ?? key;
    return vars ? raw.replace(/\{\{(\w+)\}\}/g, (_, k: string) => String(vars[k] ?? "")) : raw;
  },
});

const systemAudit = {
  actor: { kind: "system" as const, id: "local", name: "System" },
  via: "system" as const,
  effectivePrincipal: {
    id: "local",
    revision: "1",
    scope: { permissions: ["workspace.read", "graph.apply", "data-query.write"] },
  },
};

const userAudit = {
  actor: { kind: "user" as const, id: "alice", name: "Alice" },
  via: "web" as const,
  effectivePrincipal: {
    id: "alice",
    revision: "1",
    scope: { permissions: ["workspace.read", "graph.apply", "task.write"] },
  },
};

const UI_OPS: UiComponentContext["operations"] = [
  { name: "events.list", owner: "events-operations", description: "List events" },
  {
    name: "table.list",
    owner: "entity.table",
    entityType: "table",
    entityKind: "table",
    description: "List tables",
    collection: {
      space: "Entities",
      label: "Tables",
      detail: { operation: "table.show", idField: "id", inputField: "id" },
      columns: ["title"],
      locales: { en: { label: "Tables" }, ru: { label: "Таблицы" } },
    },
  },
  ...[
    { type: "data-query", en: "Queries", ru: "Запросы" },
    { type: "saved-view", en: "Views", ru: "Представления" },
  ].map(({ type, en, ru }) => ({
    name: `${type}.list`,
    owner: `entity.${type}`,
    entityType: type,
    description: en,
    collection: { space: "Entities", label: en, columns: ["title"], locales: { en: { label: en }, ru: { label: ru } } },
  })),
  {
    name: "data-query.ensure-defaults",
    owner: "entity.data-query",
    description: "Ensure defaults",
    locales: {
      en: { title: "Initialize default queries and views" },
      ru: { title: "Инициализация запросов и представлений по умолчанию" },
    },
  },
];

const lookup = createComponentLookup(
  new Map([
    ["ui.alert", { render: AlertPlugin, framework: "react" }],
    ["ui.badge", { render: BadgePlugin, framework: "react" }],
    ["ui.button", { render: ButtonPlugin, framework: "react" }],
    ["ui.card", { render: CardPlugin, framework: "react" }],
    ["ui.code-frame", { render: CodeFramePlugin, framework: "react" }],
    ["ui.copy-key", { render: CopyKeyPlugin, framework: "react" }],
    ["ui.definition-list", { render: DefinitionListPlugin, framework: "react" }],
    ["ui.disclosure", { render: DisclosurePlugin, framework: "react" }],
    ["ui.page-header", { render: PageHeaderPlugin, framework: "react" }],
    ["ui.page-loading", { render: PageLoadingPlugin, framework: "react" }],
  ]),
);

const mockCtx = (): UiComponentContext => ({
  instanceId: "ev-ctx",
  componentId: "page.events",
  operations: UI_OPS,
  invoke: () => Promise.resolve({ items: [] }),
  signal: new AbortController().signal,
  renderBlock: () => document.createElement("div"),
  renderComponent: () => Promise.resolve(document.createElement("div")),
  component: lookup,
});

const mkInitEvent = (
  id: string,
  topic: string,
  occurredAt: string,
  audit: typeof systemAudit | typeof userAudit,
  extra: Record<string, unknown>,
) => ({ id, workspaceId: "ws-init", topic, payload: {}, occurredAt, audit, ...extra });

const SYSTEM_INIT_EVENTS = [
  mkInitEvent("dq-sys", "entity.updated", "2027-01-01T10:00:00Z", systemAudit, {
    purpose: "system-initialization" as const,
    entityType: "data-query",
    entityId: "qdef-1",
    summary: "Tables",
  }),
  mkInitEvent("sv-sys", "entity.created", "2027-01-01T10:00:01Z", systemAudit, {
    purpose: "system-initialization" as const,
    entityType: "saved-view",
    entityId: "sv-1",
    summary: "Tables",
  }),
  mkInitEvent("op-dq-web", "operation.receipt", "2027-01-01T10:00:02Z", userAudit, {
    purpose: "system-initialization" as const,
    summary: "data-query.ensure-defaults (committed)",
    payload: { operation: "data-query.ensure-defaults", mode: "write", outcome: "committed" },
  }),
  mkInitEvent("op-auto-web", "operation.receipt", "2027-01-01T10:00:03Z", userAudit, {
    purpose: "system-initialization" as const,
    summary: "automation.rule.ensure-defaults (committed)",
    payload: { operation: "automation.rule.ensure-defaults", mode: "write", outcome: "committed" },
  }),
  mkInitEvent("op-dq-err", "operation.receipt", "2027-01-01T10:00:04Z", systemAudit, {
    purpose: "system-initialization" as const,
    summary: "data-query.ensure-defaults (failed)",
    payload: { operation: "data-query.ensure-defaults", mode: "write", outcome: "failed" },
  }),
  mkInitEvent("sv-user", "entity.updated", "2027-01-01T10:00:05Z", userAudit, {
    entityType: "saved-view",
    entityId: "sv-u1",
    summary: "My view",
  }),
  mkInitEvent("table-user", "entity.updated", "2027-01-01T10:00:06Z", userAudit, {
    entityType: "table",
    entityId: "tbl-1",
    summary: "users",
  }),
  mkInitEvent("op-no-type", "operation.receipt", "2027-01-01T10:00:07Z", userAudit, {
    summary: "task.update (committed)",
    payload: { operation: "task.update", mode: "write", outcome: "committed" },
  }),
  mkInitEvent("sv-system-edit", "entity.updated", "2027-01-01T10:00:08Z", systemAudit, {
    entityType: "saved-view",
    entityId: "sv-edited",
    summary: "Edited by a system operation",
  }),
  mkInitEvent("rule-init", "entity.created", "2027-01-01T10:00:09Z", systemAudit, {
    purpose: "system-initialization" as const,
    entityType: "automation.rule",
    entityId: "rule",
    summary: "Default rule",
  }),
  {
    id: "sv-no-via",
    workspaceId: "ws-init",
    topic: "entity.updated",
    entityType: "saved-view",
    entityId: "sv-hist",
    summary: "Historical view",
    payload: {},
    occurredAt: "2027-01-01T10:00:08Z",
  },
];

async function assertMemoryCategories(store: import("../packages/contracts/graph/src/index.ts").GraphStorage) {
  const scope = { graphId: "ws-init", subject: "system", revision: "1" };
  const sig = new AbortController().signal;
  await store.transaction(scope, sig, (tx) => tx.record("init-1", "ok", SYSTEM_INIT_EVENTS));
  const changes = await store.listEvents?.(scope, { category: "changes", limit: 20 }, sig);
  assert.deepEqual(
    changes?.items.map((e) => e.id),
    ["sv-no-via", "sv-system-edit", "op-no-type", "table-user", "sv-user", "op-dq-err"],
  );
  const technical = await store.listEvents?.(scope, { category: "technical", limit: 20 }, sig);
  assert.deepEqual(
    technical?.items.map((e) => e.id),
    ["rule-init", "op-dq-err", "op-auto-web", "op-dq-web", "sv-sys", "dq-sys"],
  );
  const errors = await store.listEvents?.(scope, { category: "errors", limit: 20 }, sig);
  assert.deepEqual(
    errors?.items.map((e) => e.id),
    ["op-dq-err"],
  );
}

void test("graph-memory classifies system init events as technical and keeps user changes", async () => {
  const kernel = createKernel({
    plugins: [createMemoryGraphStorage()],
    grants: { "graph-storage-memory": { read: [], provide: [graphStorage] } },
  });
  await kernel.start();
  try {
    await kernel.use(graphStorage, assertMemoryCategories);
  } finally {
    await kernel.stop();
  }
});

const SAMPLE_HEADING_EVENTS: readonly EventItem[] = [
  {
    seq: 1,
    id: "dq-1",
    topic: "entity.updated",
    purpose: "system-initialization",
    entityType: "data-query",
    entityId: "q-1",
    summary: "Таблицы",
    occurredAt: "2027-01-01T10:00:00Z",
    audit: systemAudit,
  },
  {
    seq: 2,
    id: "sv-1",
    topic: "entity.created",
    purpose: "system-initialization",
    entityType: "saved-view",
    entityId: "s-1",
    summary: "Таблицы",
    occurredAt: "2027-01-01T10:00:01Z",
    audit: systemAudit,
  },
  {
    seq: 3,
    id: "t-1",
    topic: "entity.updated",
    entityType: "table",
    entityId: "tbl-1",
    summary: "users",
    occurredAt: "2027-01-01T10:00:02Z",
    audit: userAudit,
  },
];

void test("eventHeading formats system initialization and domain events clearly in RU and EN", () => {
  const prev = localization();
  const ctx = mockCtx();
  const [dq, sv, tbl] = SAMPLE_HEADING_EVENTS as [EventItem, EventItem, EventItem];
  try {
    installLocalization(makeLocale("ru"));
    const ruCat = { "entity.updated": "Изменено", "entity.created": "Создано" };
    assert.equal(eventHeading(toFeedItem(ctx, dq, undefined, ruCat)), "Системная инициализация: Запросы — Таблицы");
    assert.equal(
      eventHeading(toFeedItem(ctx, sv, undefined, ruCat)),
      "Системная инициализация: Представления — Таблицы",
    );
    assert.equal(eventHeading(toFeedItem(ctx, tbl, undefined, ruCat)), "Изменено: Таблицы — users");
    const coded = (code: string) => ({ ...tbl, records: { "tbl-1": { code, title: "users" } } });
    assert.equal(
      eventHeading(toFeedItem(ctx, coded("TBL-001"), undefined, ruCat)),
      "Изменено: Таблицы — TBL-001 · users",
    );
    assert.equal(
      eventHeading(toFeedItem(ctx, coded("TBL-002"), undefined, ruCat)),
      "Изменено: Таблицы — TBL-002 · users",
    );
    assert.equal(eventHeading(toFeedItem(ctx, coded("users"), undefined, ruCat)), "Изменено: Таблицы — users");
    installLocalization(makeLocale("en"));
    const enCat = { "entity.updated": "Updated", "entity.created": "Created" };
    assert.equal(eventHeading(toFeedItem(ctx, dq, undefined, enCat)), "System initialization: Queries — Таблицы");
    assert.equal(eventHeading(toFeedItem(ctx, sv, undefined, enCat)), "System initialization: Views — Таблицы");
    assert.equal(eventHeading(toFeedItem(ctx, tbl, undefined, enCat)), "Updated: Tables — users");
  } finally {
    installLocalization(prev);
  }
});

const DOMAIN_DETAIL_EVENT: EventItem = {
  seq: 10,
  id: "ev-domain-1",
  workspaceId: "ws-1",
  topic: "entity.updated",
  entityType: "table",
  entityId: "tbl-42",
  summary: "orders",
  records: { "tbl-42": { code: "TBL-042", title: "orders" } },
  payload: {
    id: "node:tbl-42",
    kind: "node",
    entityType: "table",
    version: 3,
    schema: "public",
    changedFields: ["title", "description", "isDefault"],
  },
  occurredAt: "2027-01-01T12:00:00Z",
  audit: systemAudit,
};

function assertDomainDetailMarkup(el: HTMLElement) {
  const html = el.innerHTML;
  const text = el.textContent;
  assert.ok(html.includes("event-domain-change"), "expected DomainChangeCard");
  assert.ok(text.indexOf("Что изменилось") < text.indexOf("Контекст"), "What changed must appear before Context");
  assert.ok(
    text.includes("title") && text.includes("description") && text.includes("isDefault") && text.includes("public"),
  );
  const recordLink = el.querySelector('[data-testid="event-domain-change"] a[href*="tbl-42"]');
  assert.equal(recordLink?.textContent, "TBL-042 · orders");
  assert.match(el.querySelector("h1")?.textContent ?? "", /TBL-042 · orders/);
  const perm = [...el.querySelectorAll("details")].find((d) =>
    d.querySelector("summary")?.textContent.includes("Права (3)"),
  );
  assert.ok(perm && !perm.open, "expected collapsed Permissions (3) disclosure");
  assert.equal(text.includes("не измерено"), false);
  assert.equal(text.includes("system:local"), false);
  const headerBadges = [...el.querySelectorAll("header .ui-badge")].map((b) => b.textContent.trim());
  assert.ok(headerBadges.filter((b) => b === "Изменено").length <= 1);
  assert.equal(
    [...el.querySelectorAll(".ui-badge")].some((b) => b.textContent.trim() === "audit"),
    false,
  );
}

function EventDetailHarness({ context }: { context: UiComponentContext }) {
  return (
    <EventDetail
      context={context}
      id={DOMAIN_DETAIL_EVENT.id}
      operation="events.list"
      catalog={{ "entity.updated": "Изменено" }}
    />
  );
}

void test("EventDetail renders DomainChangeCard first, collapses permissions, and hides raw/duplicate/unmeasured noise", async () => {
  const prev = localization();
  try {
    installLocalization(makeLocale("ru"));
    let el: HTMLElement | undefined;
    await SharedReact.act(async () => {
      el = mountReactComponent(EventDetailHarness, {
        instanceId: "ev-detail-test",
        componentId: "page.events",
        operations: UI_OPS,
        invoke: () => Promise.resolve({ items: [DOMAIN_DETAIL_EVENT] }),
        signal: new AbortController().signal,
        renderBlock: () => document.createElement("div"),
        renderComponent: () => Promise.resolve(document.createElement("div")),
        component: lookup,
      });
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.ok(el);
    assertDomainDetailMarkup(el);
  } finally {
    installLocalization(prev);
  }
});
