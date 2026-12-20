import { t } from "./messages.ts";
import { useRef, useState, type ReactElement } from "react";
import {
  cn,
  FACET_CLASSES,
  facetForGroup,
  record,
  type UiButtonProps,
  type UiComponentContext,
  type UiInputProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";

interface FacetGroup {
  readonly id: string;
  readonly label: string;
  readonly options: readonly { readonly value: string; readonly label: string }[];
}

function parseFacetGroup(raw: unknown): FacetGroup | undefined {
  const row = record(raw);
  if (!row || typeof row.id !== "string" || typeof row.label !== "string") return undefined;
  const options = Array.isArray(row.options) ? row.options.flatMap(parseOption) : [];
  return { id: row.id, label: row.label, options };
}

function parseOption(raw: unknown) {
  if (typeof raw === "string") return [{ value: raw, label: raw }];
  const option = record(raw);
  return typeof option?.value === "string" && typeof option.label === "string"
    ? [{ value: option.value, label: option.label }]
    : [];
}

function readGroups(raw: unknown): readonly FacetGroup[] {
  return Array.isArray(raw) ? raw.map(parseFacetGroup).filter((g): g is FacetGroup => g !== undefined) : [];
}

function FacetRow({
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
  const facetKey = facetForGroup(group.id);
  const chipClass = facetKey ? FACET_CLASSES[facetKey] : "";
  return (
    <div className="flex flex-wrap items-center gap-1">
      <span className="text-meta text-muted">{group.label}:</span>
      {group.options.map(({ value: option, label }) => {
        const active = activeValue === option;
        return (
          <Button
            key={option}
            type="button"
            variant="outline"
            size="sm"
            aria-pressed={active}
            className={cn(active && chipClass)}
            onClick={() => {
              onToggle(group.id, option);
            }}
          >
            {label}
          </Button>
        );
      })}
    </div>
  );
}

function emitFilter(
  el: HTMLDivElement | null,
  instanceId: string,
  query: string,
  facets: Readonly<Record<string, string>>,
) {
  el?.dispatchEvent(new CustomEvent("madarch:filter-change", { detail: { instanceId, query, facets }, bubbles: true }));
}

function useFilterState(
  context: UiReactComponentProps["context"],
  rootRef: { readonly current: HTMLDivElement | null },
) {
  const [query, setQuery] = useState(() => (typeof context.props?.query === "string" ? context.props.query : ""));
  const [selected, setSelected] = useState<Readonly<Record<string, string>>>({});
  const toggleFacet = (groupId: string, option: string) => {
    const next = { ...selected, [groupId]: selected[groupId] === option ? "" : option };
    setSelected(next);
    emitFilter(rootRef.current, context.instanceId, query, next);
  };
  const onQueryChange = (event: { readonly target: { readonly value: string } }) => {
    setQuery(event.target.value);
    emitFilter(rootRef.current, context.instanceId, event.target.value, selected);
  };
  return { query, selected, toggleFacet, onQueryChange };
}

export default function FilterBarComponent({ context }: UiReactComponentProps): ReactElement {
  const placeholder = typeof context.props?.placeholder === "string" ? context.props.placeholder : t("filter-records");
  const groups = readGroups(context.props?.facets ?? record(context.data)?.facets);
  const rootRef = useRef<HTMLDivElement>(null);
  const { query, selected, toggleFacet, onQueryChange } = useFilterState(context, rootRef);
  const Input = context.component<UiInputProps>("ui.input");
  return (
    <div
      ref={rootRef}
      className="ui-filter-bar rounded-[var(--radius-card)] border border-line bg-[var(--surface-subtle)] p-3"
    >
      <div className="flex flex-col gap-2">
        <Input
          type="search"
          aria-label={placeholder}
          placeholder={placeholder}
          value={query}
          onChange={onQueryChange}
        />
        {groups.map((group) => (
          <FacetRow
            key={group.id}
            context={context}
            group={group}
            activeValue={selected[group.id]}
            onToggle={toggleFacet}
          />
        ))}
      </div>
    </div>
  );
}
