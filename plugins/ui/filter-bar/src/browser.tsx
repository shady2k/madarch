import { t } from "./messages.ts";
import { useState, type ReactElement } from "react";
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

type FilterState = { readonly query: string; readonly facets: Readonly<Record<string, string>> };

function readQuery(props: Readonly<Record<string, unknown>> | undefined): string {
  return typeof props?.query === "string" ? props.query : "";
}

function useFilterState(props: Readonly<Record<string, unknown>> | undefined) {
  const [local, setLocal] = useState<FilterState>(() => ({
    query: readQuery(props),
    facets: {},
  }));
  const onChange = typeof props?.onChange === "function" ? (props.onChange as (next: FilterState) => void) : undefined;
  const query = onChange ? readQuery(props) : local.query;
  const selected = onChange ? ((props?.selected as FilterState["facets"] | undefined) ?? local.facets) : local.facets;
  const update = onChange ?? setLocal;
  const toggleFacet = (groupId: string, option: string) => {
    update({ query, facets: { ...selected, [groupId]: selected[groupId] === option ? "" : option } });
  };
  const onQueryChange = (event: { readonly target: { readonly value: string } }) => {
    update({ query: event.target.value, facets: selected });
  };
  return { query, selected, toggleFacet, onQueryChange };
}

export default function FilterBarComponent({ context }: UiReactComponentProps): ReactElement {
  const placeholder = typeof context.props?.placeholder === "string" ? context.props.placeholder : t("filter-records");
  const groups = readGroups(context.props?.facets ?? record(context.data)?.facets);
  const { query, selected, toggleFacet, onQueryChange } = useFilterState(context.props);
  const Input = context.component<UiInputProps>("ui.input");
  return (
    <div className="ui-filter-bar mb-3">
      <div className="flex flex-col gap-2">
        <Input
          type="search"
          aria-label={placeholder}
          placeholder={placeholder}
          className="w-full sm:w-[280px] md:w-[320px]"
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
