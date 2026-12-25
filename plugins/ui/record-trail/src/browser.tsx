import type { ReactElement } from "react";
import {
  cn,
  type UiBreadcrumbItem,
  type UiBreadcrumbProps,
  type UiReactComponentProps,
  type UiRecordTrailProps,
} from "@madarch/contract-ui";

const str = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value : undefined);

function stringArray(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return [];
  return (value as readonly unknown[]).filter((part): part is string => typeof part === "string");
}

function objectItem(raw: object): UiBreadcrumbItem | undefined {
  const item = raw as Partial<Record<keyof UiBreadcrumbItem, unknown>>;
  const label = str(item.label);
  if (!label) return undefined;
  const href = str(item.href);
  const path = stringArray(item.path);
  const onSelect = typeof item.onSelect === "function" ? (item.onSelect as () => void) : undefined;
  return {
    label,
    ...(href ? { href } : {}),
    ...(path.length ? { path } : {}),
    ...(onSelect ? { onSelect } : {}),
  };
}

function parseItem(raw: unknown): UiBreadcrumbItem | undefined {
  if (typeof raw === "string") {
    const label = str(raw);
    return label ? { label } : undefined;
  }
  return raw && typeof raw === "object" ? objectItem(raw) : undefined;
}

function trailItems(raw: UiRecordTrailProps): readonly UiBreadcrumbItem[] {
  const source = raw.items ?? raw.crumbs ?? raw.trail ?? [];
  return Array.isArray(source)
    ? source.map(parseItem).filter((item): item is UiBreadcrumbItem => item !== undefined)
    : [];
}

export default function RecordTrailPlugin({
  context,
  props,
}: UiReactComponentProps<UiRecordTrailProps>): ReactElement | null {
  const raw = (props ?? context.props ?? {}) as UiRecordTrailProps;
  const items = trailItems(raw);
  if (!items.length) return null;
  const Breadcrumb = context.component<UiBreadcrumbProps>("ui.breadcrumb");
  const testId = str(raw.testId) ?? str(raw["data-testid"]) ?? "record-trail";
  return (
    <div data-testid={testId} className={cn("ui-record-trail min-w-0", raw.className)}>
      <Breadcrumb items={items} />
    </div>
  );
}
