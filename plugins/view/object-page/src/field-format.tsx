import { enumLabel, localization } from "@madarch/contract-i18n";
import type { ReactElement } from "react";
import type { UiBadgeProps, UiComponentContext } from "@madarch/contract-ui";
import { displayLabel, t } from "./messages.ts";

const SYSTEM_FIELDS = new Set([
  "id",
  "entityType",
  "version",
  "createdAt",
  "created_at",
  "updatedAt",
  "updated_at",
  "updatedBy",
  "updated_by",
]);

const ISO_TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;

interface FieldItem {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly mono?: boolean;
}

function parseTags(value: unknown): string[] | undefined {
  const list = Array.isArray(value) ? value : parseJsonArray(value);
  if (!list) return undefined;
  return list.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

function parseJsonArray(value: unknown): unknown[] | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed.startsWith("[")) return undefined;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function formatFieldValue(value: unknown): string | undefined {
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? t("yes") : t("no");
  if (typeof value !== "string") return undefined;
  if (ISO_TS_RE.test(value)) return formatTimestamp(value);
  return value;
}

function formatTimestamp(raw: string): string {
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return raw;
  const lang = localization()?.language() ?? "en";
  return new Intl.DateTimeFormat(lang, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

type TagBadgesProps = {
  readonly context: UiComponentContext;
  readonly tags: readonly string[];
  readonly label: string;
};
export function TagBadges({ context, tags, label }: TagBadgesProps): ReactElement | null {
  if (!tags.length) return null;
  const Badge = context.component<UiBadgeProps>("ui.badge");
  return (
    <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5" data-testid="object-tags">
      <span className="text-meta text-muted">{label}:</span>
      {tags.map((tag) => (
        <Badge key={tag} variant="outline" wrap>
          {tag}
        </Badge>
      ))}
    </div>
  );
}

type StripProps = { readonly context: UiComponentContext; readonly items: readonly FieldItem[] };
export function SystemMetadataStrip({ context, items }: StripProps): ReactElement | null {
  if (!items.length) return null;
  const DefinitionList = context.component("ui.definition-list");
  return (
    <DefinitionList
      variant="compact"
      aria-label={t("system-fields")}
      data-testid="object-system-fields"
      items={items}
    />
  );
}

type CollectionMeta = NonNullable<UiComponentContext["operations"][number]["collection"]>;

interface ClassifyInput {
  readonly entity: Readonly<Record<string, unknown>>;
  readonly skip: readonly (string | undefined)[];
  readonly metadata: CollectionMeta;
  readonly owner: string;
  readonly schema?: { readonly fields: readonly { readonly name: string; readonly kind: string }[] } | null;
}

interface ClassifiedFields {
  readonly items: FieldItem[];
  readonly system: FieldItem[];
  tags: string[];
  readonly formatted: { name: string; format: string; source: string }[];
  readonly technical: Record<string, unknown>;
}

function displayValue(name: string, value: unknown, p: ClassifyInput): string | null | undefined {
  const field = p.schema?.fields.find((f) => f.name === name);
  if (field?.kind === "list") {
    const items = parseTags(value);
    return items && (items.length ? items.join(", ") : null);
  }
  const formatted = formatFieldValue(value);
  return typeof value === "string" && formatted !== undefined
    ? enumLabel(p.owner, p.metadata.locales, formatted)
    : formatted;
}

function pushScalar(name: string, value: unknown, label: string, p: ClassifyInput, out: ClassifiedFields): boolean {
  const display = displayValue(name, value, p);
  if (display === undefined) return false;
  if (display === null) return true;
  const entry: FieldItem = { id: name, label, value: display, ...(name === "id" ? { mono: true } : {}) };
  if (SYSTEM_FIELDS.has(name)) out.system.push(entry);
  else out.items.push(entry);
  return true;
}

function isDisplayField(name: string, p: ClassifyInput): boolean {
  if (SYSTEM_FIELDS.has(name)) return true;
  if (p.schema) return p.schema.fields.some((field) => field.name === name);
  return true;
}

function classifyOne(name: string, value: unknown, p: ClassifyInput, out: ClassifiedFields): void {
  const parsedTags = name === "tags" ? parseTags(value) : undefined;
  if (parsedTags) {
    out.tags = parsedTags;
    return;
  }
  const format = p.metadata.fields?.[name];
  if (format && typeof value === "string") {
    out.formatted.push({ name, format, source: value });
    return;
  }
  if (isDisplayField(name, p) && pushScalar(name, value, displayLabel(name, p), p, out)) return;
  out.technical[name] = value;
}

function orderRank(name: string, order: ReadonlyMap<string, number>): number {
  return order.get(name) ?? Number.MAX_SAFE_INTEGER;
}

export function classifyEntityFields(p: ClassifyInput): ClassifiedFields {
  const out: ClassifiedFields = { items: [], system: [], tags: [], formatted: [], technical: {} };
  for (const [name, value] of Object.entries(p.entity)) {
    if (!p.skip.includes(name)) classifyOne(name, value, p, out);
  }
  if (p.schema?.fields.length) {
    const order = new Map(p.schema.fields.map((f, i) => [f.name, i]));
    out.items.sort((a, b) => orderRank(a.id, order) - orderRank(b.id, order));
    out.formatted.sort((a, b) => orderRank(a.name, order) - orderRank(b.name, order));
  }
  return out;
}
