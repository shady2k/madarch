import type { ReactElement } from "react";
import {
  cn,
  type QueryFilter,
  type QuerySort,
  type RowFieldMeta,
  type UiBadgeProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiReactComponentProps,
  type UiViewDescriptionProps,
  type ViewDensity,
  type ViewDisplayMode,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

function modeLabel(mode: ViewDisplayMode | undefined): string {
  if (mode === "board") return t("mode-board");
  if (mode === "tree") return t("mode-tree");
  return t("mode-table");
}

function densityLabel(density: ViewDensity | undefined): string {
  return density === "compact" ? t("density-compact") : t("density-normal");
}

function fieldLabel(fields: readonly RowFieldMeta[] | undefined, key: string): string {
  return fields?.find((field) => field.key === key)?.label ?? key;
}

function sortText(sort: QuerySort | undefined, fields: readonly RowFieldMeta[] | undefined): string | undefined {
  if (!sort) return undefined;
  const direction = sort.direction === "desc" ? t("direction-desc") : t("direction-asc");
  return t("sort", { field: fieldLabel(fields, sort.field), direction });
}

function summaryText(raw: UiViewDescriptionProps): string {
  const settings = raw.settings ?? {};
  const count = raw.columns?.length ?? settings.columns?.length ?? 0;
  return t("summary", {
    display: modeLabel(settings.display),
    density: densityLabel(settings.density),
    columns: t("columns", { count }),
  });
}

interface DescriptionTag {
  readonly key: string;
  readonly label: string;
  readonly testId?: string;
  readonly variant?: UiBadgeProps["variant"];
}

function hasActiveFilter(filter: QueryFilter | undefined): boolean {
  if (!filter) return false;
  if (filter.op === "and" || filter.op === "or") return filter.items.some(hasActiveFilter);
  return true;
}

function descriptionTags(raw: UiViewDescriptionProps): DescriptionTag[] {
  const tags: DescriptionTag[] = [];
  const settings = raw.settings ?? {};
  if (raw.isDefault)
    tags.push({ key: "default", label: t("default"), testId: "view-description-default", variant: "neutral" });
  if (hasActiveFilter(settings.filter))
    tags.push({ key: "filter", label: t("filtered"), testId: "view-description-filter", variant: "outline" });
  const sort = sortText(settings.sort, raw.fields);
  if (sort) tags.push({ key: "sort", label: sort, variant: "outline" });
  if (settings.groupBy) {
    tags.push({
      key: "group",
      label: t("group", { field: fieldLabel(raw.fields, settings.groupBy) }),
      variant: "outline",
    });
  }
  return tags;
}

function DescriptionTags({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiViewDescriptionProps;
}): ReactElement | null {
  const tags = descriptionTags(raw);
  if (tags.length === 0) return null;
  const Badge = context.component<UiBadgeProps>("ui.badge");
  return (
    <div className="flex flex-wrap items-center gap-1">
      {tags.map((tag) => (
        <Badge key={tag.key} variant={tag.variant ?? "outline"} {...(tag.testId ? { "data-testid": tag.testId } : {})}>
          {tag.label}
        </Badge>
      ))}
    </div>
  );
}

function DefaultAction({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiViewDescriptionProps;
}): ReactElement | null {
  if (raw.canSetDefault !== true || typeof raw.onSetDefault !== "function" || raw.isDefault === true) return null;
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="self-start"
      disabled={raw.busy === true}
      data-testid="view-description-set-default"
      onClick={raw.onSetDefault}
    >
      {t("set-default")}
    </Button>
  );
}

export default function ViewDescriptionComponent({
  context,
  props,
}: UiReactComponentProps<UiViewDescriptionProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiViewDescriptionProps;
  const title = typeof raw.title === "string" && raw.title.trim() ? raw.title : t("untitled");
  return (
    <div
      className={cn(
        "ui-view-description flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-small text-secondary",
        raw.className,
      )}
      data-testid="view-description"
      data-default={raw.isDefault === true ? "true" : undefined}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
        <span className="min-w-0 truncate font-medium text-ink" data-testid="view-description-title">
          {title}
        </span>
        <span className="text-meta text-muted" data-testid="view-description-summary">
          {summaryText(raw)}
        </span>
      </div>
      <DescriptionTags context={context} raw={raw} />
      <DefaultAction context={context} raw={raw} />
    </div>
  );
}
