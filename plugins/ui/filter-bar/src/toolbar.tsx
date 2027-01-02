import { useId, useState, type ReactElement } from "react";
import {
  cn,
  type UiButtonProps,
  type UiComponentContext,
  type UiInputChangeEvent,
  type UiInputProps,
} from "@madarch/contract-ui";
import { isFacetActive, type FacetGroup } from "./facets.ts";
import { t } from "./messages.ts";

function countLabel(context: UiComponentContext): string {
  const label = context.props?.countLabel;
  return typeof label === "string" ? label : "";
}

const allSelected = (group: FacetGroup, value?: string) =>
  Boolean(
    group.multi &&
    group.allSelectedLabel &&
    group.options.length &&
    group.options.every((o) => isFacetActive(value, o.value, true)),
  );

const countActive = (groups: readonly FacetGroup[], selected: Readonly<Record<string, string>>): number =>
  groups.reduce((total, group) => {
    const val = selected[group.id] ?? "";
    if (!val || allSelected(group, val)) return total;
    return total + (group.multi ? val.split(",").filter(Boolean).length : 1);
  }, 0);

function CollapsibleGroup({
  context,
  group,
  activeValue,
  onToggle,
}: {
  readonly context: UiComponentContext;
  readonly group: FacetGroup;
  readonly activeValue: string | undefined;
  readonly onToggle: (groupId: string, option: string) => void;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={group.label}>
      {group.options.map(({ value, label }) => {
        const active = isFacetActive(activeValue, value, group.multi);
        return (
          <Button
            key={value}
            type="button"
            variant={active ? "default" : "outline"}
            size="sm"
            aria-pressed={active}
            onClick={() => {
              onToggle(group.id, value);
            }}
          >
            {label}
          </Button>
        );
      })}
    </div>
  );
}

interface CollapsibleProps {
  readonly context: UiComponentContext;
  readonly placeholder: string;
  readonly groups: readonly FacetGroup[];
  readonly query: string;
  readonly selected: Readonly<Record<string, string>>;
  readonly onQueryChange: (event: UiInputChangeEvent) => void;
  readonly onToggle: (groupId: string, option: string) => void;
}

function CountSpan({ label }: { readonly label: string }): ReactElement | null {
  if (!label) return null;
  return <span className="shrink-0 whitespace-nowrap text-small text-secondary tabular-nums">{label}</span>;
}

function readToggleMeta(context: UiComponentContext) {
  const raw = context.props;
  const active = Boolean(raw?.filterActive);
  const label = typeof raw?.filterLabel === "string" ? raw.filterLabel : "";
  return {
    countLabel: countLabel(context),
    active,
    buttonText: active && label ? label : t("filters"),
    onToggleFilter: raw?.onToggleFilter as () => void,
  };
}

function searchLabels(context: UiComponentContext) {
  const label = context.props?.searchLabel;
  const help = context.props?.searchHelp;
  return { label: typeof label === "string" ? label : "", help: typeof help === "string" ? help : "" };
}

function ToggleToolbar({ context, placeholder, query, onQueryChange }: CollapsibleProps): ReactElement {
  const Input = context.component<UiInputProps>("ui.input");
  const Button = context.component<UiButtonProps>("ui.button");
  const meta = readToggleMeta(context);
  const { label, help } = searchLabels(context);
  const descriptionId = useId();
  return (
    <div className={cn("ui-filter-bar mt-4 flex flex-col gap-1", help ? "mb-2" : "mb-4")}>
      {label ? <span className="text-small font-medium text-ink">{label}</span> : null}
      <div className="flex flex-wrap items-center gap-2">
        <Input
          className="min-w-0 max-w-md flex-1"
          type="search"
          aria-label={label || placeholder}
          {...(help ? { "aria-describedby": descriptionId } : {})}
          placeholder={placeholder}
          value={query}
          onChange={onQueryChange}
        />
        <CountSpan label={meta.countLabel} />
        <div className="ml-auto">
          <Button type="button" variant="outline" size="sm" aria-pressed={meta.active} onClick={meta.onToggleFilter}>
            {meta.buttonText}
          </Button>
        </div>
      </div>
      {help ? (
        <p id={descriptionId} className="m-0 text-small text-secondary">
          {help}
        </p>
      ) : null}
    </div>
  );
}

function ExpandButton({
  context,
  activeCount,
  summary,
  open,
  onClick,
}: {
  readonly context: UiComponentContext;
  readonly activeCount: number;
  readonly summary?: string | undefined;
  readonly open: boolean;
  readonly onClick: () => void;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const label = activeCount > 0 ? `${t("filters")} · ${String(activeCount)}` : (summary ?? t("filters"));
  return (
    <Button
      type="button"
      variant={activeCount > 0 ? "default" : "outline"}
      size="sm"
      className="shrink-0 tabular-nums"
      aria-expanded={open}
      aria-pressed={open || activeCount > 0}
      onClick={onClick}
    >
      {label}
    </Button>
  );
}

function FacetGroups({
  context,
  groups,
  selected,
  onToggle,
}: Pick<CollapsibleProps, "context" | "groups" | "selected" | "onToggle">): ReactElement {
  return (
    <>
      {groups.map((group) => (
        <CollapsibleGroup
          key={group.id}
          context={context}
          group={group}
          activeValue={selected[group.id]}
          onToggle={onToggle}
        />
      ))}
    </>
  );
}

export function CollapsibleFilterBar(props: CollapsibleProps): ReactElement {
  const [open, setOpen] = useState(false);
  if (typeof props.context.props?.onToggleFilter === "function") return <ToggleToolbar {...props} />;
  const { context, placeholder, groups, query, selected, onQueryChange, onToggle } = props;
  const Input = context.component<UiInputProps>("ui.input");
  const toggleOpen = () => {
    setOpen((v) => !v);
  };
  return (
    <div className="ui-filter-bar flex min-w-0 flex-col gap-2 border-b border-line pb-3">
      <div className="flex min-w-0 items-center gap-2">
        <Input
          type="search"
          aria-label={placeholder}
          placeholder={placeholder}
          className="min-w-0 flex-1 sm:max-w-[300px]"
          value={query}
          onChange={onQueryChange}
        />
        <CountSpan label={countLabel(context)} />
        <ExpandButton
          context={context}
          activeCount={countActive(groups, selected)}
          summary={groups.find((group) => allSelected(group, selected[group.id]))?.allSelectedLabel}
          open={open}
          onClick={toggleOpen}
        />
      </div>
      {open ? <FacetGroups context={context} groups={groups} selected={selected} onToggle={onToggle} /> : null}
    </div>
  );
}
