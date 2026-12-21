import { enumLabel, localization } from "@madarch/contract-i18n";
import type { ReactElement } from "react";
import type { UiBadgeProps, UiComponentContext } from "@madarch/contract-ui";
import { fieldLabel, t } from "./messages.ts";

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

const DATE_FIELDS = new Set(["createdAt", "created_at", "updatedAt", "updated_at", "date", "target_date", "due_date"]);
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

function formatFieldValue(name: string, value: unknown): string | undefined {
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? t("yes") : t("no");
  if (typeof value !== "string") return undefined;
  if (DATE_FIELDS.has(name) && ISO_TS_RE.test(value)) return formatTimestamp(value);
  return value;
}

function formatTimestamp(raw: string): string {
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return raw;
  const lang = localization()?.language() ?? "en";
  return new Intl.DateTimeFormat(lang, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

export function TagBadges({
  context,
  tags,
}: {
  readonly context: UiComponentContext;
  readonly tags: readonly string[];
}): ReactElement | null {
  if (!tags.length) return null;
  const Badge = context.component<UiBadgeProps>("ui.badge");
  return (
    <div className="flex flex-wrap items-center gap-1.5" data-testid="object-tags">
      <span className="text-meta text-muted">{t("field-tags")}:</span>
      {tags.map((tag) => (
        <Badge key={tag} variant="outline">
          {tag}
        </Badge>
      ))}
    </div>
  );
}

export function SystemMetadataStrip({ items }: { readonly items: readonly FieldItem[] }): ReactElement | null {
  if (!items.length) return null;
  return (
    <dl
      aria-label={t("system-fields")}
      data-testid="object-system-fields"
      className="m-0 flex flex-wrap items-baseline gap-x-5 gap-y-1.5 rounded-[var(--radius-card)] border border-line bg-[var(--surface-subtle)] px-3 py-2 text-meta"
    >
      {items.map(({ id, label, value, mono }) => (
        <div key={id} className="flex min-w-0 items-baseline gap-1.5">
          <dt className="shrink-0 text-muted">{label}:</dt>
          <dd className={mono ? "m-0 break-all font-mono text-ink" : "m-0 break-words text-ink"}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

type CollectionMeta = NonNullable<UiComponentContext["operations"][number]["collection"]>;

interface ClassifyInput {
  readonly entity: Readonly<Record<string, unknown>>;
  readonly skip: readonly (string | undefined)[];
  readonly metadata: CollectionMeta;
  readonly owner: string;
}

interface ClassifiedFields {
  readonly items: FieldItem[];
  readonly system: FieldItem[];
  tags: string[];
  readonly formatted: { name: string; format: string; source: string }[];
  readonly technical: Record<string, unknown>;
}

function pushScalar(name: string, value: unknown, label: string, p: ClassifyInput, out: ClassifiedFields): boolean {
  const formatted = formatFieldValue(name, value);
  if (formatted === undefined) return false;
  const display = typeof value === "string" ? enumLabel(p.owner, p.metadata.locales, formatted) : formatted;
  const entry: FieldItem = { id: name, label, value: display, ...(name === "id" ? { mono: true } : {}) };
  if (SYSTEM_FIELDS.has(name)) out.system.push(entry);
  else out.items.push(entry);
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
  const label = fieldLabel(name);
  if (label && pushScalar(name, value, label, p, out)) return;
  out.technical[name] = value;
}

export function classifyEntityFields(p: ClassifyInput): ClassifiedFields {
  const out: ClassifiedFields = { items: [], system: [], tags: [], formatted: [], technical: {} };
  for (const [name, value] of Object.entries(p.entity)) {
    if (!p.skip.includes(name)) classifyOne(name, value, p, out);
  }
  return out;
}
