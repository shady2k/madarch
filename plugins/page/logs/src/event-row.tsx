import type { Audit } from "@madarch/contract-audit";
import {
  localization,
  lookupLabel,
  lookupMetadataTitle,
  lookupRecordTitle,
  missingLabel,
} from "@madarch/contract-i18n";
import {
  hashHref,
  targetHref,
  ownerPresentation,
  record,
  relationSources,
  resolveRelationLabel,
  type UiBadgeVariant,
  type UiComponentContext,
  type UiPresentation,
} from "@madarch/contract-ui";
import { parseReceipt } from "./receipt.ts";
import { actorKindLabel, outcomeLabel, viaLabel, t } from "./messages.ts";
import { edgeOf, isRelation } from "./names.ts";

type Seq = number | string;
export type EventItem = {
  seq: Seq;
  id: string;
  topic: string;
  occurredAt: string;
  payload?: unknown;
  labels?: unknown;
  records?: unknown;
  progress?: unknown;
  audit?: Audit;
  workspaceId?: string;
} & Partial<Record<"entityType" | "entityId" | "actor" | "summary", string>>;
export function isEventItem(row: Record<string, unknown> | undefined): row is Record<string, unknown> & EventItem {
  return (
    row !== undefined &&
    (typeof row.seq === "string" ? /^\d+$/.test(row.seq) : Number.isInteger(row.seq)) &&
    ["id", "topic", "occurredAt"].every((key) => typeof row[key] === "string") &&
    ["entityType", "entityId", "actor", "summary"].every(
      (key) => row[key] === undefined || typeof row[key] === "string",
    )
  );
}
type Names = ReadonlyMap<string, string>;
export type EventCatalog = Readonly<Record<string, string>>;
export type AutomationTitleEntry = { readonly name?: string; readonly titles?: Readonly<Record<string, string>> };
export type AutomationTitles = Readonly<Record<string, AutomationTitleEntry>>;
const nonEmpty = (v: unknown) => (typeof v === "string" && v.trim() ? v : undefined);
function parseRuleTitles(raw: unknown): Readonly<Record<string, string>> | undefined {
  const rawTitles = record(raw);
  if (!rawTitles) return undefined;
  return Object.fromEntries(
    Object.entries(rawTitles).flatMap(([k, v]) => {
      const label = nonEmpty(v);
      return label ? ([[k, label]] as const) : [];
    }),
  );
}
export function parseAutomationTitles(raw: unknown): AutomationTitles {
  const items = record(raw)?.items;
  if (!Array.isArray(items)) return {};
  const entries = (items as unknown[]).flatMap((entry) => {
    const row = record(entry);
    const id = nonEmpty(row?.ruleId);
    if (!id) return [];
    const name = nonEmpty(row?.name);
    const titles = parseRuleTitles(row?.titles);
    return [[id, { ...(name && { name }), ...(titles && { titles }) }]] as const;
  });
  return Object.fromEntries(entries);
}
function titleForLanguage(titles: Readonly<Record<string, string>> | undefined): string | undefined {
  if (!titles) return undefined;
  const lang = (localization()?.language() ?? "").split("-")[0] ?? "";
  return (lang && Object.hasOwn(titles, lang) ? titles[lang] : undefined) ?? titles.en;
}
function localizedRuleTitle(rules: AutomationTitles | undefined, ruleId: string | undefined): string | undefined {
  const entry = rules && ruleId && Object.hasOwn(rules, ruleId) ? rules[ruleId] : undefined;
  return entry ? (titleForLanguage(entry.titles) ?? entry.name) : undefined;
}
function ruleIdOf(item: EventItem): string | undefined {
  const payload = record(item.payload);
  return (
    nonEmpty(payload?.ruleId) ??
    nonEmpty(payload?.automationId) ??
    (item.audit?.actor.kind === "automation" ? nonEmpty(item.audit.actor.id) : undefined)
  );
}
export function parseEventCatalog(raw: unknown): EventCatalog {
  const items = record(raw)?.items;
  if (!Array.isArray(items)) return {};
  const entries = (items as unknown[]).flatMap((entry) => {
    const row = record(entry);
    const topic = typeof row?.topic === "string" ? row.topic.trim() : "";
    if (!topic) return [];
    const label = lookupMetadataTitle(nonEmpty(row?.owner) ?? "page.logs", topic, row?.locales);
    return label ? ([[topic, label]] as const) : [];
  });
  return Object.fromEntries(entries);
}
const badgeVariant = (topic: string): UiBadgeVariant => {
  if (topic.endsWith(".deleted") || topic.endsWith(".revoked")) return "attention";
  if (topic.endsWith(".created")) return "code";
  if (topic.endsWith(".updated")) return "arch";
  if (topic.endsWith(".supported")) return "proc";
  return "neutral";
};
const ERROR_OUTCOMES = new Set(["failed", "denied", "rolled_back", "error"]);
const SYSTEM_ACTORS: Readonly<Record<string, () => string>> = {
  local: () => t("actor-local"),
  system: () => t("actor-kind-system"),
  translation: () => t("actor-translation"),
};
function operationTitle(ctx: UiComponentContext, opName: string): string {
  const op = ctx.operations.find((o) => o.name === opName);
  const namespace = `operation.${opName}`;
  const label = lookupMetadataTitle(namespace, opName, op?.locales);
  if (label) return label;
  missingLabel(namespace, opName, "title");
  return t("operation-historical");
}
function localizedEntityLabel(owner: string, entityType: string, locales: unknown): string | undefined {
  if (!locales) return undefined;
  return (
    lookupMetadataTitle(owner, entityType, locales) ??
    lookupLabel(`${owner}:${entityType}`, locales as Parameters<typeof lookupLabel>[1], "label")
  );
}
function entityTypeLabel(ctx: UiComponentContext, entityType: string): string | undefined {
  if (entityType === "automation.run") return t("entity-automation-run");
  if (entityType.startsWith("auth.")) return undefined;
  const op = ctx.operations.find((o) => o.entityType === entityType && o.collection);
  if (!op) return undefined;
  return localizedEntityLabel(op.owner, entityType, op.collection?.locales ?? op.locales) ?? op.collection?.label;
}
function actorLabel(actor?: string): string | undefined {
  if (actor?.toLowerCase() === "system") return t("actor-kind-system");
  return actor
    ? Object.hasOwn(SYSTEM_ACTORS, actor)
      ? SYSTEM_ACTORS[actor]?.()
      : lookupRecordTitle(actor)
    : undefined;
}
function authTopicTitle(topic: string): string | undefined {
  if (topic === "auth.request.rejected") return t("event-auth-request-rejected");
  if (topic === "auth.token.rejected") return t("event-auth-token-rejected");
  return undefined;
}
function topicTitle(topic: string, catalog?: EventCatalog): string {
  const auth = authTopicTitle(topic);
  if (catalog && Object.hasOwn(catalog, topic)) return catalog[topic] ?? auth ?? t("historical-event");
  if (auth) return auth;
  if (!catalog) return "";
  return t("historical-event");
}

function lookupPresentation(source: UiPresentation, key: string): string | undefined {
  return lookupLabel(source.namespace, source.locales, key);
}

type RelationLabelResolver = {
  readonly sources: ReturnType<typeof relationSources>;
  readonly owners: readonly UiPresentation[];
  readonly resolved: Map<string, string | undefined>;
};

const relationCache = new WeakMap<UiComponentContext["operations"], Map<string, RelationLabelResolver>>();

function getRelationResolver(operations: UiComponentContext["operations"]): RelationLabelResolver {
  const lang = localization()?.language() ?? "";
  let byLang = relationCache.get(operations);
  if (!byLang) {
    byLang = new Map();
    relationCache.set(operations, byLang);
  }
  let resolver = byLang.get(lang);
  if (!resolver) {
    const owners: UiPresentation[] = [];
    for (const op of operations) {
      const source = ownerPresentation(op);
      if (source) owners.push(source);
    }
    resolver = {
      sources: relationSources(operations),
      owners,
      resolved: new Map(),
    };
    byLang.set(lang, resolver);
  }
  return resolver;
}

function relationLabel(ctx: UiComponentContext, rel: string | undefined): string | undefined {
  if (!rel) return undefined;
  const resolver = getRelationResolver(ctx.operations);
  if (resolver.resolved.has(rel)) return resolver.resolved.get(rel);
  const unique = resolveRelationLabel(rel, lookupPresentation, {
    direction: "forward",
    sources: resolver.sources,
    missing: () => "",
  });
  let label: string | undefined = unique || undefined;
  if (!label) {
    const key = `rel-${encodeURIComponent(rel)}:forward`;
    const labels = new Set<string>();
    for (const source of resolver.owners) {
      const candidate = lookupPresentation(source, key);
      if (candidate) labels.add(candidate);
    }
    if (labels.size === 1) label = [...labels][0];
  }
  resolver.resolved.set(rel, label);
  return label;
}

function edgeTitle(ctx: UiComponentContext, item: EventItem, catalog?: EventCatalog) {
  if (!isRelation(item.topic)) return undefined;
  const rel = edgeOf(item)?.rel ?? nonEmpty(record(item.payload)?.relationType);
  return relationLabel(ctx, rel) ?? topicTitle(item.topic, catalog);
}
function eventRecordTitle(id: string, raw: string | undefined, names?: Names) {
  const summary = nonEmpty(raw);
  return lookupRecordTitle(summary && summary !== id ? summary : names?.get(id), id);
}
const automationRunTitle = (i: EventItem, automations?: AutomationTitles) =>
  i.entityType === "automation.run" ? localizedRuleTitle(automations, ruleIdOf(i)) : undefined;
function receiptTitle(ctx: UiComponentContext, i: EventItem, catalog?: EventCatalog) {
  if (i.topic !== "operation.receipt") return undefined;
  const operation = parseReceipt(i)?.operation;
  return operation ? operationTitle(ctx, operation) : topicTitle(i.topic, catalog);
}
const SYSTEM_INIT_OPS = new Set(["data-query.ensure-defaults", "automation.rule.ensure-defaults"]);
const SYSTEM_INIT_ENTITY_KEYS = {
  "data-query": ["system-init-data-query", "system-init-data-query-unnamed"],
  "saved-view": ["system-init-saved-view", "system-init-saved-view-unnamed"],
  "automation.rule": ["system-init-automation-rule", "system-init-automation-rule-unnamed"],
} as const;
const SYSTEM_INIT_OP_KEYS = {
  "data-query.ensure-defaults": "system-init-data-query-unnamed",
  "automation.rule.ensure-defaults": "system-init-automation-rule-unnamed",
} as const;
function systemInitReceiptTitle(i: EventItem): string | undefined {
  const op = parseReceipt(i)?.operation;
  return op && Object.hasOwn(SYSTEM_INIT_OP_KEYS, op)
    ? t(SYSTEM_INIT_OP_KEYS[op as keyof typeof SYSTEM_INIT_OP_KEYS])
    : undefined;
}
function systemInitEntityTitle(i: EventItem, names?: Names): string | undefined {
  const entityType = i.entityType;
  if (i.audit?.via !== "system" || !entityType || !Object.hasOwn(SYSTEM_INIT_ENTITY_KEYS, entityType)) {
    return undefined;
  }
  const [namedKey, unnamedKey] = SYSTEM_INIT_ENTITY_KEYS[entityType as keyof typeof SYSTEM_INIT_ENTITY_KEYS];
  const name = i.entityId ? eventRecordTitle(i.entityId, i.summary, names) : nonEmpty(i.summary);
  return name ? t(namedKey, { name }) : t(unnamedKey);
}
function systemInitTitle(i: EventItem, names?: Names): string | undefined {
  return i.topic === "operation.receipt" ? systemInitReceiptTitle(i) : systemInitEntityTitle(i, names);
}
function isSystemInitEvent(i: EventItem): boolean {
  if (i.topic === "operation.receipt") {
    const op = parseReceipt(i)?.operation;
    return op !== undefined && SYSTEM_INIT_OPS.has(op);
  }
  return i.audit?.via === "system" && Boolean(i.entityType && Object.hasOwn(SYSTEM_INIT_ENTITY_KEYS, i.entityType));
}
function isDomainEntityEvent(i: EventItem): boolean {
  if (i.topic === "operation.receipt" || i.topic.startsWith("auth.") || i.topic === "fill.chunk.completed") {
    return false;
  }
  return i.topic.startsWith("entity.") || i.topic.startsWith("relation.");
}
function recordOrTopicTitle(i: EventItem, names?: Names, catalog?: EventCatalog): string {
  const fromEntity = i.entityId ? eventRecordTitle(i.entityId, i.summary, names) : undefined;
  return fromEntity ?? nonEmpty(i.summary) ?? topicTitle(i.topic, catalog);
}
function entityTitle(
  ctx: UiComponentContext,
  i: EventItem,
  names?: Names,
  catalog?: EventCatalog,
  automations?: AutomationTitles,
) {
  if (i.topic.startsWith("auth.")) return topicTitle(i.topic, catalog);
  return (
    systemInitTitle(i, names) ??
    receiptTitle(ctx, i, catalog) ??
    edgeTitle(ctx, i, catalog) ??
    automationRunTitle(i, automations) ??
    recordOrTopicTitle(i, names, catalog)
  );
}
function runEventHref(item: EventItem): string | undefined {
  if (item.entityType !== "automation.run" || !item.entityId) return undefined;
  const ruleId = record(item.payload)?.ruleId;
  return typeof ruleId === "string" && ruleId ? hashHref("automations", ruleId, "runs", item.entityId) : undefined;
}
export function recordHref(ctx: UiComponentContext, type: string | undefined, id: string): string | undefined {
  if (!type || ctx.objectRouteAvailable === false) return undefined;
  const entityKind = ctx.operations.find((o) => o.entityType === type && o.collection?.detail)?.entityKind;
  return entityKind ? targetHref({ kind: "object", ref: { entityKind, id } }) : undefined;
}
function eventRecord(item: EventItem, id: string) {
  const records = record(item.records);
  return records && Object.hasOwn(records, id) ? record(records[id]) : undefined;
}
function entityHref(ctx: UiComponentContext, item: EventItem) {
  const run = runEventHref(item);
  if (run || !item.entityId || item.topic.endsWith(".deleted")) return run;
  return recordHref(ctx, item.entityType, item.entityId);
}
function endpointLabel(title: string | undefined, code: string | undefined) {
  if (code && title && code !== title) return `${code} · ${title}`;
  return code ?? title ?? t("related-record");
}
function relationEndpoints(ctx: UiComponentContext, item: EventItem, names?: Names) {
  const edge = edgeOf(item);
  if (!edge) return undefined;
  const endpoint = (id: string) => {
    const data = eventRecord(item, id);
    return {
      label: endpointLabel(lookupRecordTitle(data?.title ?? names?.get(id), id), nonEmpty(data?.code)),
      href: recordHref(ctx, nonEmpty(data?.type), id),
    };
  };
  return { from: endpoint(edge.fromId), to: endpoint(edge.toId) };
}
function badgeFor(
  item: EventItem,
  catalog?: EventCatalog,
): { label: string; variant: UiBadgeVariant; status: boolean } {
  const receipt = parseReceipt(item);
  const variant: UiBadgeVariant =
    (receipt?.outcome && ERROR_OUTCOMES.has(receipt.outcome)) || item.topic.startsWith("auth.")
      ? "attention"
      : badgeVariant(item.topic);
  return { label: topicTitle(item.topic, catalog), variant, status: true };
}
const SUCCESS_OUTCOMES = new Set(["committed", "success", "succeeded", "completed"]);
export function resultTone(): Record<string, string> {
  return Object.fromEntries<string>([
    ...[...ERROR_OUTCOMES].map((key) => [outcomeLabel(key), "attention"] as const),
    ...[...SUCCESS_OUTCOMES].map((key) => [outcomeLabel(key), "code"] as const),
    [t("result-unauthorized"), "attention"],
    [t("result-deleted"), "attention"],
    [t("result-revoked"), "attention"],
    [t("result-created"), "code"],
    [t("result-write"), "code"],
    [t("result-updated"), "arch"],
    [t("result-started"), "proc"],
    [t("mode-read"), "neutral"],
  ]);
}
function namedActor(actor: NonNullable<NonNullable<EventItem["audit"]>["actor"]>) {
  if (actor.name && actor.name !== actor.kind && actor.name !== actor.id) {
    return lookupRecordTitle(actor.name, actor.id) ?? actorKindLabel(actor.kind);
  }
  return actorKindLabel(actor.kind);
}
function systemActor(id: string) {
  return Object.hasOwn(SYSTEM_ACTORS, id) ? SYSTEM_ACTORS[id]?.() : undefined;
}
function formatActor(actor: Audit["actor"], automations?: AutomationTitles): string {
  if (actor.id === "local") return t("actor-local-owner");
  const system = systemActor(actor.id);
  if (system) return system;
  if (actor.kind === "system") return actorKindLabel(actor.kind);
  if (actor.kind === "automation") {
    const label = localizedRuleTitle(automations, actor.id) ?? namedActor(actor);
    return t("actor-automation-typed", { name: label });
  }
  return namedActor(actor);
}
function eventActor(item: EventItem, automations?: AutomationTitles) {
  const actor = item.audit?.actor;
  if (!actor) return actorLabel(item.actor);
  return formatActor(actor, automations);
}
function eventCausedBy(item: EventItem, automations?: AutomationTitles) {
  const cause = item.audit?.causedBy?.actor;
  if (!cause) return undefined;
  const actor = item.audit?.actor;
  if (actor && cause.kind === actor.kind && cause.id === actor.id) return undefined;
  return formatActor(cause, automations);
}
function formatTime(iso: string) {
  const ms = Date.parse(iso);
  return Number.isFinite(ms)
    ? new Intl.DateTimeFormat(localization()?.language() || undefined, {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })
        .format(ms)
        .replace(/\./g, "")
    : iso;
}
function explicitOutcome(item: EventItem) {
  return parseReceipt(item)?.outcome ?? nonEmpty(record(item.payload)?.outcome);
}
const TOPIC_RESULTS: Readonly<Record<string, () => string>> = {
  created: () => t("result-created"),
  updated: () => t("result-updated"),
  deleted: () => t("result-deleted"),
  supported: () => t("result-write"),
  revoked: () => t("result-revoked"),
  queued: () => t("result-started"),
  started: () => t("result-started"),
};
function receiptResult(item: EventItem): string | undefined {
  if (item.topic !== "operation.receipt") return undefined;
  const raw = explicitOutcome(item);
  if (!raw) return undefined;
  if (!SUCCESS_OUTCOMES.has(raw)) return outcomeLabel(raw);
  return record(item.payload)?.mode === "read" ? t("mode-read") : t("result-write");
}
function eventResult(item: EventItem) {
  if (item.topic.startsWith("auth.")) return t("result-unauthorized");
  const receipt = receiptResult(item);
  if (receipt) return receipt;
  const raw = explicitOutcome(item);
  if (raw) return outcomeLabel(raw);
  if (item.topic === "fill.chunk.completed") return t("result-started");
  const suffix = item.topic.split(".").at(-1) ?? "";
  const result = Object.hasOwn(TOPIC_RESULTS, suffix) ? TOPIC_RESULTS[suffix] : undefined;
  return result ? result() : t("result-success");
}
function fillProgress(item: EventItem) {
  const chunk = item.topic === "fill.chunk.completed";
  const payload = record(item.payload);
  const progress = record(item.progress) ?? (chunk ? payload : undefined);
  return {
    chunk,
    runId: nonEmpty(progress?.runId) ?? item.audit?.runId ?? nonEmpty(payload?.runId),
    counters: progressLabel(progress),
  };
}
function progressLabel(progress?: Record<string, unknown>) {
  const [processed, total] = [progress?.processed, progress?.total];
  if (typeof processed !== "number" || typeof total !== "number") return undefined;
  return t("fill-progress", { processed, total });
}
function eventOrigin(item: EventItem, automations?: AutomationTitles) {
  return {
    causeId: item.audit?.causedBy?.eventId,
    author: eventActor(item, automations) ?? "—",
    causedBy: eventCausedBy(item, automations) ?? "—",
    via: item.audit?.via ? viaLabel(item.audit.via) : t("via-unknown"),
  };
}
function durationLabel(ms: unknown) {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return t("not-measured");
  const lang = localization()?.language();
  if (ms < 1000)
    return new Intl.NumberFormat(lang, {
      style: "unit",
      unit: "millisecond",
      maximumFractionDigits: 0,
    }).format(ms);
  return new Intl.NumberFormat(lang, {
    style: "unit",
    unit: "second",
    maximumFractionDigits: 1,
  }).format(ms / 1000);
}
function operationTiming(item: EventItem) {
  const payload = item.topic === "operation.receipt" ? record(item.payload) : undefined;
  const duration = payload && durationLabel(payload.durationMs);
  const mode = payload?.mode === "read" ? t("mode-read") : payload?.mode === "write" ? t("mode-write") : undefined;
  return { mode, duration };
}
function authSubtitle(item: EventItem): string | undefined {
  const payload = record(item.payload);
  if (item.topic === "auth.token.rejected") return nonEmpty(payload?.clientName) ?? nonEmpty(payload?.channel);
  if (item.topic === "auth.request.rejected") return nonEmpty(payload?.source);
  return undefined;
}
export function toFeedItem(
  ctx: UiComponentContext,
  item: EventItem,
  names?: Names,
  catalog?: EventCatalog,
  automations?: AutomationTitles,
) {
  const { chunk, runId, counters } = fillProgress(item);
  const title = chunk ? t("fill-progress-title") : entityTitle(ctx, item, names, catalog, automations);
  const tag = item.topic.startsWith("auth.")
    ? authSubtitle(item)
    : item.entityType
      ? entityTypeLabel(ctx, item.entityType)
      : undefined;
  return {
    ...operationTiming(item),
    id: `${item.id}-${String(item.seq)}`,
    eventId: item.id,
    runId,
    ...eventOrigin(item, automations),
    progress: counters,
    title,
    occurredAt: item.occurredAt,
    time: formatTime(item.occurredAt),
    result: eventResult(item),
    badge: badgeFor(item, catalog),
    href: entityHref(ctx, item),
    runHref: runEventHref(item),
    tag,
    code: item.entityId ? nonEmpty(eventRecord(item, item.entityId)?.code) : undefined,
    endpoints: relationEndpoints(ctx, item, names),
    systemInit: isSystemInitEvent(item),
    domain: isDomainEntityEvent(item),
  };
}
export type FeedItem = ReturnType<typeof toFeedItem>;
function formatDomainActionHeading(action: string, type: string | undefined, title: string): string {
  return type ? t("domain-heading-typed", { action, type, title }) : t("domain-heading-plain", { action, title });
}
function domainHeading(item: FeedItem): string | undefined {
  if (item.systemInit) return item.title;
  if (!item.domain) return undefined;
  const action = item.badge.label || item.result;
  const subject = item.code ?? item.title;
  return action && subject && subject !== action ? formatDomainActionHeading(action, item.tag, subject) : undefined;
}
export const eventHeading = (item: FeedItem): string => {
  const domain = domainHeading(item);
  if (domain) return domain;
  const { code, tag, title } = item;
  return code && tag ? `${tag} · ${code}` : (code ?? title);
};
export const eventCaption = ({ code, title, tag, domain, systemInit }: FeedItem): string | undefined => {
  if (code && code !== title) return title;
  if (domain || systemInit) return undefined;
  return tag;
};
const opt = (value: string, label: string) => ({ value, label });
export const topicFacets = (catalog?: EventCatalog) => {
  const options = catalog ? Object.entries(catalog).map(([value, label]) => opt(value, label)) : [];
  if (!options.length) return [];
  return [
    {
      id: "topic",
      label: t("filter-topic"),
      options,
    },
  ];
};
