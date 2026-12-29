import { createElement, type ReactElement, type ReactNode } from "react";
import {
  cn,
  type UiBreadcrumbItem,
  type UiBreadcrumbProps,
  type UiComponentContext,
  type UiComponentType,
  type UiCriteriaItem,
  type UiCriteriaListProps,
  type UiDisclosureProps,
  type UiPageHeaderProps,
  type UiReactComponentProps,
  type UiRecordHeaderProps,
  type UiRecordTrailProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

const str = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value : undefined);

function toCriteriaEntry(raw: unknown): string | undefined {
  if (typeof raw === "string") return str(raw);
  if (!raw || typeof raw !== "object") return undefined;
  const item = raw as Partial<Record<keyof UiCriteriaItem, unknown>>;
  return str(item.label) ?? str(item.text) ?? str(item.content);
}

function criteriaArray(value: unknown): readonly (string | UiCriteriaItem)[] | undefined {
  return Array.isArray(value) ? (value as readonly (string | UiCriteriaItem)[]) : undefined;
}

function criteriaList(raw: UiRecordHeaderProps): readonly (string | UiCriteriaItem)[] {
  const source = criteriaArray(raw.criteriaItems ?? raw.criteria);
  if (source) return source.filter((entry) => toCriteriaEntry(entry) !== undefined);
  if (typeof raw.criteria !== "string") return [];
  return raw.criteria
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function parseTrailItem(entry: string | UiBreadcrumbItem): UiBreadcrumbItem | undefined {
  if (typeof entry === "string") return str(entry) ? { label: entry } : undefined;
  return str(entry.label) ? entry : undefined;
}

function trailItems(raw: UiRecordHeaderProps): readonly UiBreadcrumbItem[] {
  const source = raw.trail ?? raw.crumbs ?? [];
  return source.map(parseTrailItem).filter((entry): entry is UiBreadcrumbItem => entry !== undefined);
}

function HeaderTrail({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiRecordHeaderProps;
}): unknown {
  const items = trailItems(raw);
  if (!items.length) return raw.breadcrumbs;
  if (context.hasReactComponent?.("ui.record-trail") === true) {
    const Trail = context.component<UiRecordTrailProps>("ui.record-trail");
    return <Trail items={items} />;
  }
  const Breadcrumb = context.component<UiBreadcrumbProps>("ui.breadcrumb");
  return <Breadcrumb items={items} />;
}

function FallbackCriteria({ entries }: { readonly entries: readonly (string | UiCriteriaItem)[] }): ReactElement {
  return (
    <ol className="m-0 flex list-none flex-col gap-1.5 p-0">
      {entries.map((entry, index) => (
        <li key={String(index)} className="text-small text-ink">
          {String(index + 1)}. {toCriteriaEntry(entry)}
        </li>
      ))}
    </ol>
  );
}

function criteriaContent(
  context: UiComponentContext,
  entries: readonly (string | UiCriteriaItem)[],
  unsupported: unknown,
): ReactNode {
  if (!entries.length) return unsupported as ReactNode;
  if (context.hasReactComponent?.("ui.criteria-list") === true) {
    const CriteriaList = context.component<UiCriteriaListProps>("ui.criteria-list");
    return <CriteriaList items={entries} />;
  }
  return <FallbackCriteria entries={entries} />;
}

function criteriaUnsupported(raw: UiRecordHeaderProps): unknown {
  if (typeof raw.criteria === "string" || Array.isArray(raw.criteria)) return undefined;
  return raw.criteria;
}

function criteriaHeading(raw: UiRecordHeaderProps, entries: readonly (string | UiCriteriaItem)[]): string {
  const label = str(raw.criteriaLabel) ?? t("criteria");
  return entries.length ? `${label} · ${String(entries.length)}` : label;
}

function HeaderCriteria({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiRecordHeaderProps;
}): ReactElement | null {
  const entries = criteriaList(raw);
  const unsupported = criteriaUnsupported(raw);
  if (!entries.length && unsupported === undefined) return null;
  const Disclosure = context.component<UiDisclosureProps>("ui.disclosure");
  return (
    <div className="min-w-0" data-slot="criteria">
      <Disclosure label={criteriaHeading(raw, entries)}>{criteriaContent(context, entries, unsupported)}</Disclosure>
    </div>
  );
}

function headerDisplayProps(raw: UiRecordHeaderProps) {
  return {
    title: raw.title,
    variant: raw.variant ?? "entity",
    ...(raw.titleStyle ? { titleStyle: raw.titleStyle } : {}),
    ...(raw.hideTitle === undefined ? {} : { hideTitle: raw.hideTitle }),
    ...(raw.compact === undefined ? {} : { compact: raw.compact }),
    ...(raw.badgePosition ? { badgePosition: raw.badgePosition } : {}),
  };
}

function headerContentProps(raw: UiRecordHeaderProps) {
  return {
    ...(raw.titleControl === undefined ? {} : { titleControl: raw.titleControl }),
    ...(raw.titleControlBefore ? { titleControlBefore: true } : {}),
    ...(raw.lead === undefined ? {} : { lead: raw.lead }),
    ...(raw.description ? { description: raw.description } : {}),
    ...(raw.badge === undefined ? {} : { badge: raw.badge }),
    ...(raw.metadata === undefined ? {} : { metadata: raw.metadata }),
    ...(raw.actions === undefined ? {} : { actions: raw.actions }),
  };
}

function headerProps(raw: UiRecordHeaderProps, breadcrumbs: unknown): UiPageHeaderProps {
  return {
    ...headerDisplayProps(raw),
    ...headerContentProps(raw),
    ...(breadcrumbs === undefined ? {} : { breadcrumbs }),
  };
}

export default function RecordHeaderPlugin({
  context,
  props,
}: UiReactComponentProps<UiRecordHeaderProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiRecordHeaderProps;
  const Header: UiComponentType<UiPageHeaderProps> = context.component<UiPageHeaderProps>("ui.page-header");
  const testId = str(raw.testId) ?? str(raw["data-testid"]) ?? "record-header";
  return (
    <div data-testid={testId} className={cn("ui-record-header min-w-0", raw.className)}>
      {createElement(Header, headerProps(raw, HeaderTrail({ context, raw })))}
      <HeaderCriteria context={context} raw={raw} />
    </div>
  );
}
