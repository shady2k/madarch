import { publicGraphTitle } from "@madarch/contract-graph";
import type { automationRuleListOperation } from "@madarch/contract-automation";
import { isJsonValue, nonEmptyString as nonEmpty, type JsonValue } from "@madarch/contract-object";
import type { eventsCatalogOperation } from "@madarch/contract-graph/operations";
import {
  eventResultCodes,
  isEventError,
  projectEventPresentation,
  type EventPresentation,
  type EventPurpose,
} from "@madarch/contract-event-log";
import type { Audit } from "@madarch/contract-audit";
import {
  localization,
  lookupLabel,
  lookupMetadataTitle,
  lookupRecordTitle,
  type Dictionaries,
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
import { actorKindLabel, operationLabel, resultLabel, viaLabel, t } from "./messages.ts";
import { edgeOf, isRelation } from "./names.ts";

type Seq = number | string;
export type EventItem = {
  seq: Seq;
  id: string;
  topic: string;
  occurredAt: string;
  payload?: JsonValue | undefined;
  labels?: object | undefined;
  records?: object | undefined;
  progress?: object | undefined;
  audit?: Audit;
  purpose?: EventPurpose;
  groupId?: string;
  primary?: boolean;
  groupEvents?: readonly EventItem[];
  presentation?: EventPresentation;
  workspaceId?: string;
} & Partial<Record<"entityType" | "entityId" | "actor" | "summary", string>>;
function hasEventIdentity(
  raw: object | undefined,
): raw is Omit<EventItem, "labels" | "records" | "progress" | "payload"> {
  const row = record(raw);
  return (
    row !== undefined &&
    (typeof row.seq === "string" ? /^\d+$/.test(row.seq) : Number.isInteger(row.seq)) &&
    ["id", "topic", "occurredAt"].every((key) => typeof row[key] === "string") &&
    ["entityType", "entityId", "actor", "summary"].every(
      (key) => row[key] === undefined || typeof row[key] === "string",
    )
  );
}
function decodeGroupEvents(value: unknown): readonly EventItem[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const decoded = value.flatMap((entry) => decodeEventItem(record(entry)) ?? []);
  return decoded.length ? decoded : undefined;
}
export function decodeEventItem(raw: object | undefined): EventItem | undefined {
  if (!hasEventIdentity(raw)) return undefined;
  const { payload, ...fields } = record(raw) ?? {};
  const groupEvents = decodeGroupEvents(fields.groupEvents);
  return {
    ...raw,
    payload: isJsonValue(payload) ? payload : undefined,
    labels: record(fields.labels),
    records: record(fields.records),
    progress: record(fields.progress),
    ...(typeof fields.groupId === "string" && fields.groupId ? { groupId: fields.groupId } : {}),
    ...(fields.primary === true ? { primary: true } : {}),
    ...(groupEvents ? { groupEvents } : {}),
  };
}
type Names = ReadonlyMap<string, string>;
export type EventCatalog = Readonly<Record<string, string>>;
export type AutomationTitleEntry = { readonly name?: string; readonly titles?: Readonly<Record<string, string>> };
export type AutomationTitles = Readonly<Record<string, AutomationTitleEntry>>;
export function parseAutomationTitles(
  page: Awaited<ReturnType<typeof automationRuleListOperation.call>>,
): AutomationTitles {
  return Object.fromEntries(
    page.items.flatMap((row) => {
      if (!row) return [];
      const { ruleId, name, titles } = row;
      const localized =
        titles &&
        Object.fromEntries(
          Object.entries(titles).flatMap(([key, value]) => (value === undefined ? [] : [[key, value]])),
        );
      return [[ruleId, { ...(name && { name }), ...(localized && { titles: localized }) }]] as const;
    }),
  );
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
export function parseEventCatalog(catalog: Awaited<ReturnType<typeof eventsCatalogOperation.call>>): EventCatalog {
  const entries = catalog.items.flatMap((row) => {
    const topic = row.topic.trim();
    if (!topic) return [];
    const label = lookupMetadataTitle(nonEmpty(row.owner) ?? "page.logs", topic, row.locales);
    return label ? ([[topic, label]] as const) : [];
  });
  return Object.fromEntries(entries);
}
const SYSTEM_ACTORS: Readonly<Record<string, () => string>> = {
  local: () => t("actor-local"),
  system: () => t("actor-kind-system"),
  translation: () => t("actor-translation"),
  "anonymous-http": () => t("actor-anonymous-http"),
  "unknown-token": () => t("actor-unknown-token"),
};
function localizedEntityLabel(
  owner: string,
  entityType: string,
  locales: Dictionaries | undefined,
): string | undefined {
  if (!locales) return undefined;
  return lookupMetadataTitle(owner, entityType, locales) ?? lookupLabel(`${owner}:${entityType}`, locales, "label");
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
const cleanGraphTitle = (type: string | undefined, value: string | undefined) =>
  value ? publicGraphTitle(type, value) : undefined;
const pickRecordTitle = (
  type: string | undefined,
  summary: string | undefined,
  id: string,
  resolved: string | undefined,
) => {
  if (type === "statement" && resolved) return resolved;
  return summary && summary !== id ? summary : resolved;
};
function eventRecordTitle(item: EventItem, id: string, raw: string | undefined, names?: Names) {
  const rec = eventRecord(item, id);
  const type = item.entityType ?? nonEmpty(rec?.type);
  const resolved = names?.get(id) ?? nonEmpty(rec?.title);
  return lookupRecordTitle(cleanGraphTitle(type, pickRecordTitle(type, nonEmpty(raw), id, resolved)), id);
}
const automationRunTitle = (i: EventItem, automations?: AutomationTitles) =>
  i.entityType === "automation.run" ? localizedRuleTitle(automations, ruleIdOf(i)) : undefined;
function receiptObjectTitle(ctx: UiComponentContext, item: EventItem, id: string) {
  const data = eventRecord(item, id);
  const type = nonEmpty(data?.type);
  const label = type ? entityTypeLabel(ctx, type) : undefined;
  const name = nonEmpty(data?.code) ?? lookupRecordTitle(data?.title, id);
  return name && label ? `${label} · ${name}` : name;
}
function genericReceiptTitle(mode: EventPresentation["operation"], name?: string) {
  if (mode === "read") return t("receipt-read-title");
  if (mode === "write" || name === "graph.write") return t("receipt-write-title");
  return t("receipt-title");
}
function visibleReceiptTitle(
  ctx: UiComponentContext,
  operation: string | undefined,
  payload: ReturnType<typeof record>,
) {
  return operation && ctx.operations.some((op) => op.name === operation)
    ? lookupMetadataTitle("page.logs", operation, payload?.title)
    : undefined;
}
function receiptTargetTitle(ctx: UiComponentContext, item: EventItem) {
  const target = record(record(item.payload)?.target);
  if (target?.kind === "batch") return t("graph-write-batch");
  if (target?.kind !== "object" || typeof target.id !== "string") return undefined;
  return receiptObjectTitle(ctx, item, target.id);
}
function receiptTitle(ctx: UiComponentContext, item: EventItem) {
  if (item.topic !== "operation.receipt") return undefined;
  const operation = parseReceipt(item)?.operation;
  return (
    receiptTargetTitle(ctx, item) ??
    visibleReceiptTitle(ctx, operation, record(item.payload)) ??
    genericReceiptTitle(presentationFor(item).operation, operation)
  );
}
function isDomainEntityEvent(i: EventItem): boolean {
  if (i.topic === "operation.receipt" || i.topic.startsWith("auth.") || i.topic === "fill.chunk.completed") {
    return false;
  }
  return i.topic.startsWith("entity.") || i.topic.startsWith("relation.");
}
function recordOrTopicTitle(i: EventItem, names?: Names, catalog?: EventCatalog): string {
  const fromEntity = i.entityId ? eventRecordTitle(i, i.entityId, i.summary, names) : undefined;
  const rawSummary = nonEmpty(i.summary);
  return (
    fromEntity ?? (rawSummary ? publicGraphTitle(i.entityType, rawSummary) : undefined) ?? topicTitle(i.topic, catalog)
  );
}
function entityTitle(
  ctx: UiComponentContext,
  i: EventItem,
  names?: Names,
  catalog?: EventCatalog,
  automations?: AutomationTitles,
) {
  if (i.presentation?.family === "access") return topicTitle(i.topic, catalog);
  return (
    receiptTitle(ctx, i) ??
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
const presentationFor = (item: EventItem) => item.presentation ?? projectEventPresentation(item);
function badgeFor(item: EventItem, catalog?: EventCatalog) {
  const variant = toneFor(presentationFor(item).result);
  return { label: topicTitle(item.topic, catalog), variant, status: true };
}
function toneFor(code: EventPresentation["result"]): UiBadgeVariant {
  if (isEventError(code)) return "attention";
  if (code === "success" || code === "completed") return "code";
  if (code === "running" || code === "queued") return "arch";
  return code === "partial" ? "key" : "neutral";
}
export function resultTone(): Record<string, UiBadgeVariant> {
  return Object.fromEntries(eventResultCodes.map((code) => [resultLabel(code), toneFor(code)]));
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
function progressLabel(progress?: object) {
  if (!progress || !("processed" in progress) || !("total" in progress)) return undefined;
  const { processed, total } = progress;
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
function durationLabel(ms: number | undefined) {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return t("not-measured");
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
  const { durationMs } = payload ?? {};
  const duration = payload && durationLabel(typeof durationMs === "number" ? durationMs : undefined);
  return { duration };
}
function authSubtitle(item: EventItem): string | undefined {
  const payload = record(item.payload);
  if (item.topic === "auth.token.rejected") return nonEmpty(payload?.clientName) ?? nonEmpty(payload?.channel);
  if (item.topic === "auth.request.rejected") return nonEmpty(payload?.source);
  return undefined;
}
export interface FeedItem {
  readonly duration?: string | undefined;
  readonly id: string;
  readonly eventId: string;
  readonly runId?: string | undefined;
  readonly causeId?: string | undefined;
  readonly author: string;
  readonly causedBy: string;
  readonly via: string;
  readonly progress?: string | undefined;
  readonly title: string;
  readonly occurredAt: string;
  readonly time: string;
  readonly result: string;
  readonly operation: string;
  readonly badge: ReturnType<typeof badgeFor>;
  readonly href?: string | undefined;
  readonly runHref?: string | undefined;
  readonly tag?: string | undefined;
  readonly code?: string | undefined;
  readonly endpoints?: ReturnType<typeof relationEndpoints>;
  readonly systemInit: boolean;
  readonly domain: boolean;
  readonly groupEvents?: readonly FeedItem[];
}
function mapGroupEvents(
  ctx: UiComponentContext,
  members: EventItem["groupEvents"],
  names?: Names,
  catalog?: EventCatalog,
  automations?: AutomationTitles,
): readonly FeedItem[] | undefined {
  if (!members?.length) return undefined;
  return members.map((member) => toFeedItem(ctx, member, names, catalog, automations));
}
function itemTag(ctx: UiComponentContext, item: EventItem): string | undefined {
  if (item.topic.startsWith("auth.")) return authSubtitle(item);
  return item.entityType ? entityTypeLabel(ctx, item.entityType) : undefined;
}
export function toFeedItem(
  ctx: UiComponentContext,
  item: EventItem,
  names?: Names,
  catalog?: EventCatalog,
  automations?: AutomationTitles,
): FeedItem {
  const { chunk, runId, counters } = fillProgress(item);
  const presentation = presentationFor(item);
  const title = chunk ? t("fill-progress-title") : entityTitle(ctx, item, names, catalog, automations);
  const tag = itemTag(ctx, item);
  const groupEvents = mapGroupEvents(ctx, item.groupEvents, names, catalog, automations);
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
    result: resultLabel(presentation.result),
    operation: operationLabel(presentation.operation),
    badge: badgeFor(item, catalog),
    href: entityHref(ctx, item),
    runHref: runEventHref(item),
    tag,
    code: item.entityId ? nonEmpty(eventRecord(item, item.entityId)?.code) : undefined,
    endpoints: relationEndpoints(ctx, item, names),
    systemInit: item.purpose === "system-initialization",
    domain: isDomainEntityEvent(item),
    ...(groupEvents ? { groupEvents } : {}),
  };
}
export function groupFactsLabel(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return t("group-facts-one", { count });
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return t("group-facts-few", { count });
  return t("group-facts-many", { count });
}
export function eventRecordLabel({ code, title }: Pick<FeedItem, "code" | "title">): string {
  if (!title) return code ?? "";
  return code && code !== title ? `${code} · ${title}` : title;
}

export const eventHeading = (item: FeedItem): string => {
  if (item.systemInit) {
    return item.tag
      ? t("system-init-typed", { type: item.tag, title: item.title })
      : t("system-init-heading", { title: item.title });
  }
  const { code, tag, title } = item;
  return code && tag ? `${tag} · ${code}` : (code ?? title);
};
export const eventCaption = ({ code, title, tag, domain, systemInit }: FeedItem): string | undefined => {
  if (domain || systemInit) return undefined;
  if (code && code !== title) return title;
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
