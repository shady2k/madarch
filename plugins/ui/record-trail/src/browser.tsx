import type { ReactElement } from "react";
import {
  cn,
  record,
  type UiBreadcrumbItem,
  type UiBreadcrumbProps,
  type UiReactComponentProps,
  type UiRecordTrailProps,
} from "@madarch/contract-ui";

const str = (value: string | undefined): string | undefined =>
  typeof value === "string" && value.trim() ? value : undefined;

function objectItem(item: object): UiBreadcrumbItem | undefined {
  const label = "label" in item && typeof item.label === "string" ? str(item.label) : undefined;
  if (!label) return undefined;
  return { label, ...itemTarget(item) };
}

function itemPath(item: object): readonly string[] {
  return "path" in item && Array.isArray(item.path) ? item.path.filter((part) => typeof part === "string") : [];
}

function itemTarget(item: object): Omit<UiBreadcrumbItem, "label"> {
  const href = "href" in item && typeof item.href === "string" ? str(item.href) : undefined;
  const path = itemPath(item);
  const onSelect =
    "onSelect" in item && typeof item.onSelect === "function" ? (item.onSelect as () => void) : undefined;
  return {
    ...(href ? { href } : {}),
    ...(path.length ? { path } : {}),
    ...(onSelect ? { onSelect } : {}),
  };
}

function trailItems(raw: UiRecordTrailProps): readonly UiBreadcrumbItem[] {
  const source = raw.items ?? raw.crumbs ?? raw.trail ?? [];
  return Array.isArray(source)
    ? source.flatMap((item) => {
        if (typeof item === "string") {
          const label = str(item);
          return label ? [{ label }] : [];
        }
        const row = record(item);
        return row ? (objectItem(row) ?? []) : [];
      })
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
