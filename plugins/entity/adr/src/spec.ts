import { internalEntityCatalogSource } from "@madarch/entity-runtime";
import { t } from "./messages.ts";
import { countActiveRelations, readView } from "@madarch/entity-runtime";
import { makeMeta, patchMeta, stripProv } from "./meta.ts";
import { RELATION_RULES, RELATION_TYPES, initCounts, type EntityBase, type EntitySnapshot } from "./store.ts";
import { assertAllowedKeys, checkEntityId, optEnum, optString, reqString, type JsonRecord } from "./validators.ts";
export const ADR_STATUSES = ["proposed", "accepted", "superseded", "deprecated", "rejected"] as const;
export type AdrStatus = (typeof ADR_STATUSES)[number];
const FIELDS = [
  "title",
  "summary",
  "body",
  "tags",
  "status",
  "context",
  "decision",
  "consequences",
  "date",
  "identifier",
  "outcome",
  "decision_reason",
  "decided_at",
] as const;
export const ADR_FIELD_KEYS = Object.freeze({
  identifier: "identifier",
  title: FIELDS[0],
  status: "status",
  context: "context",
  decision: "decision",
  consequences: "consequences",
  date: "date",
  tags: "tags",
} as const);
export const ADR_MATCH_RULES = Object.freeze({
  statuses: ADR_STATUSES,
  defaultStatus: "proposed" as AdrStatus,
  defaultTags: Object.freeze(["adr"] as const),
  fields: ADR_FIELD_KEYS,
  frontmatterKinds: Object.freeze(["adr"] as const),
  pathPattern: /(^|\/)(adrs?|decisions)\/|\badr-\d+/i,
  idPattern: /(?:^|\/)adr[-_ ]?(\d+)\.(?:md|mdx)$/i,
  titlePrefixPattern: /^ADR[- ]\d+/i,
  statusLinePattern: /^\s*\*\*\s*(?:статус|status)\s*:?\s*(?:\*\*)?\s*:?\s*([\p{L}-]+)/iu,
  statusAliases: Object.freeze<Readonly<Record<string, AdrStatus>>>({
    accepted: "accepted",
    принято: "accepted",
    proposed: "proposed",
    предложено: "proposed",
    superseded: "superseded",
    заменено: "superseded",
    deprecated: "deprecated",
    устарело: "deprecated",
    rejected: "rejected",
    отклонено: "rejected",
  }),
  sectionPatterns: Object.freeze({
    context: /^(context|контекст|problem|проблема)/i,
    decision: /^(decision|решение)/i,
    consequences: /^(consequences|последствия|trade-?offs)/i,
  }),
});
export interface AdrEntity extends EntityBase {
  readonly entityType: "adr";
  readonly status: AdrStatus;
  readonly context: string;
  readonly decision: string;
  readonly consequences: string;
  readonly date: string;
  readonly identifier?: string;
  readonly outcome?: string;
  readonly decision_reason?: string;
  readonly decided_at?: string;
}
export interface AdrListInput {
  status?: AdrStatus;
  identifier?: string;
  tag?: string;
  limit: number;
  offset: number;
}
const COMPAT_FIELDS = [
  ["identifier", false],
  ["outcome", true],
  ["decision_reason", true],
  ["decided_at", false],
] as const;
const BODY_FIELDS = Object.freeze([
  Object.freeze({ field: "context", format: "markdown" }),
  Object.freeze({ field: "decision", format: "markdown" }),
  Object.freeze({ field: "consequences", format: "markdown" }),
  Object.freeze({ field: "body", format: "markdown" }),
]);
export const ADR_TYPE_RULE = Object.freeze({
  dag: { root: false, dependencies: [] } as const,
  pluginId: "system.entity.adr",
  entityType: "adr",
  kind: "doc.adr",
  title: t("title"),
  owner: "adr",
  sources: [internalEntityCatalogSource] as const,
  prefix: "adr",
  createIdPrefix: "ADR",
  idPrefix: "ADR",
  key: Object.freeze(["identifier"]),
  fields: FIELDS,
  authoringGuide: {
    fallback: "en",
    locales: {
      en: {
        hints: {
          context: "Explain the problem, constraints, and alternatives considered.",
          decision: "State one choice and why it beats the alternatives.",
          status: "State whether the decision is proposed, accepted, or no longer current.",
          consequences: "Record benefits, trade-offs, and follow-up work.",
        },
        avoid: [
          "Do not record a choice without its rationale or alternatives.",
          "Do not hide the costs of the chosen option.",
        ],
        example:
          "docToolchain ADR-16 (accepted): look for marked scripts in the project before the installation, rather than keeping a config list or editing the shared installation. Overrides stay local but can change task behaviour, so dtcw warns when one is used.",
      },
      ru: {
        hints: {
          context: "Опишите проблему, ограничения и рассмотренные альтернативы.",
          decision: "Запишите один выбор и объясните, почему он предпочтительнее альтернатив.",
          status: "Укажите, предложено ли решение, принято или уже не действует.",
          consequences: "Зафиксируйте выгоды, компромиссы и дальнейшие действия.",
        },
        avoid: ["Не записывайте выбор без причин и альтернатив.", "Не скрывайте издержки выбранного варианта."],
        example:
          "docToolchain, ADR-16 (принято): искать помеченные скрипты сначала в проекте, а не вести реестр в конфигурации или менять общую установку. Переопределение локально, но меняет поведение задачи, поэтому dtcw предупреждает о нём.",
      },
    },
  } as const,
  statuses: ADR_STATUSES,
  relationTypes: RELATION_TYPES,
  relations: RELATION_RULES,
  presentation: Object.freeze({ version: "1.0.0" as const, bodyFields: BODY_FIELDS, acceptsBlocks: true }),
  grounding: Object.freeze({
    publication: { field: ADR_FIELD_KEYS.status, values: ["accepted"] satisfies readonly AdrStatus[] },
    blocks: Object.freeze([
      Object.freeze({ field: "context", kind: "field" as const }),
      Object.freeze({ field: "decision", kind: "field" as const }),
      Object.freeze({ field: "consequences", kind: "field" as const }),
      Object.freeze({ field: "body", kind: "field" as const }),
    ]),
  }),
  rules: Object.freeze({ noSelfRelations: true, requireExistingEndpoints: true, softRetractRelations: true }),
});
function optCompat(
  data: JsonRecord,
  base?: AdrEntity,
): Pick<AdrEntity, "identifier" | "outcome" | "decision_reason" | "decided_at"> {
  const out: { identifier?: string; outcome?: string; decision_reason?: string; decided_at?: string } = {};
  for (const [key, allowEmpty] of COMPAT_FIELDS) {
    const val = optString(data, key, allowEmpty) ?? base?.[key];
    if (val !== undefined) out[key] = val;
  }
  return out;
}
export function createAdr(data: JsonRecord, explicitId: string | undefined, actor: string, now: string): AdrEntity {
  assertAllowedKeys(stripProv(data), [...FIELDS, "id", "requestId"], "adr");
  const id = checkEntityId(explicitId ?? `adr-${crypto.randomUUID().slice(0, 8)}`);
  const meta = makeMeta(id, "adr", data, actor, now);
  return Object.freeze({
    ...meta,
    entityType: "adr" as const,
    status: optEnum(data, "status", ADR_STATUSES) ?? "proposed",
    context: reqString(data, "context"),
    decision: reqString(data, "decision"),
    consequences: optString(data, "consequences", true) ?? "",
    date: optString(data, "date") ?? now.slice(0, 10),
    ...optCompat(data),
  });
}
export function patchAdr(existing: AdrEntity, patch: JsonRecord, actor: string, now: string): AdrEntity {
  assertAllowedKeys(stripProv(patch), FIELDS, "adr");
  const meta = patchMeta(existing, patch, actor, now);
  return Object.freeze({
    ...meta,
    entityType: "adr" as const,
    status: optEnum(patch, "status", ADR_STATUSES) ?? existing.status,
    context: optString(patch, "context") ?? existing.context,
    decision: optString(patch, "decision") ?? existing.decision,
    consequences: optString(patch, "consequences", true) ?? existing.consequences,
    date: optString(patch, "date") ?? existing.date,
    ...optCompat(patch, existing),
  });
}
export function matchesAdr(adr: AdrEntity, input: AdrListInput): boolean {
  if (input.status !== undefined && adr.status !== input.status) return false;
  if (input.identifier !== undefined && adr.identifier !== input.identifier) return false;
  return input.tag === undefined || adr.tags.includes(input.tag);
}
export type AdrListItem = Omit<AdrEntity, "context" | "decision" | "consequences" | "summary" | "createdBy"> & {
  readonly shortId: string | null;
  readonly summary: string | null;
  readonly createdBy: string | null;
};
const ADR_READ_VIEW = { idPrefix: ADR_TYPE_RULE.createIdPrefix, summaryField: "summary" } as const;
function toAdrListItem(adr: AdrEntity): AdrListItem {
  const { context: _c, decision: _d, consequences: _q, ...rest } = adr;
  void _c;
  void _d;
  void _q;
  const view = readView(ADR_READ_VIEW, { ...adr });
  const out = {
    ...rest,
    shortId: typeof view["shortId"] === "string" ? view["shortId"] : null,
    summary: typeof view["summary"] === "string" ? view["summary"] : null,
    createdBy: typeof view["createdBy"] === "string" ? view["createdBy"] : null,
  };
  if (Object.hasOwn(view, "confirmation") && Reflect.get(view, "confirmation") !== undefined) {
    Object.assign(out, { confirmation: view["confirmation"] });
  } else {
    Reflect.deleteProperty(out, "confirmation");
  }
  return Object.freeze(out);
}
export function filterAdrs(snapshot: EntitySnapshot<AdrEntity>, input: AdrListInput) {
  const matched = [...snapshot.entities.values()]
    .filter((adr) => matchesAdr(adr, input))
    .sort((a, b) => a.id.localeCompare(b.id));
  return { items: matched.slice(input.offset, input.offset + input.limit).map(toAdrListItem), total: matched.length };
}
function adrSearchText(a: AdrEntity): string {
  const parts = [a.id, a.identifier ?? "", a.title, a.summary ?? "", a.body ?? "", ...a.tags, a.status, a.context];
  return [...parts, a.decision, a.consequences, a.outcome ?? "", a.decision_reason ?? "", a.decided_at ?? ""].join(
    "\n",
  );
}
export function searchAdrs(snapshot: EntitySnapshot<AdrEntity>, query: string, limit: number) {
  const needle = query.trim().toLowerCase();
  const matched = [...snapshot.entities.values()]
    .filter((a) => adrSearchText(a).toLowerCase().includes(needle))
    .sort((a, b) => a.id.localeCompare(b.id));
  return { items: matched.slice(0, limit), total: matched.length };
}
export function buildAdrSummary(snapshot: EntitySnapshot<AdrEntity>) {
  const byStatus = initCounts(ADR_STATUSES);
  for (const adr of snapshot.entities.values()) byStatus[adr.status] += 1;
  return {
    entityType: "adr",
    total: snapshot.entities.size,
    byStatus,
    activeRelationsByType: countActiveRelations(snapshot, RELATION_TYPES),
  };
}
