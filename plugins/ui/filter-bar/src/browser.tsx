import { useState, type ReactElement } from "react";
import {
  cn,
  FACET_CLASSES,
  facetForGroup,
  record,
  type UiButtonProps,
  type UiComponentContext,
  type UiInputChangeEvent,
  type UiInputProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { isFacetActive, readGroups, toggleFacetValue, type FacetGroup, type FilterState } from "./facets.ts";
import { CollapsibleFilterBar } from "./toolbar.tsx";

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
        const active = isFacetActive(activeValue, option, group.multi);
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

function useFilterState(
  queryProp: string,
  onChange: ((next: FilterState) => void) | undefined,
  selectedProp: FilterState["facets"] | undefined,
  groups: readonly FacetGroup[],
) {
  const [local, setLocal] = useState<FilterState>(() => ({ query: queryProp, facets: {} }));
  const query = onChange ? queryProp : local.query;
  const selected = onChange ? (selectedProp ?? local.facets) : local.facets;
  const update = onChange ?? setLocal;
  const toggleFacet = (groupId: string, option: string) => {
    const multi = groups.find((group) => group.id === groupId)?.multi === true;
    update({ query, facets: { ...selected, [groupId]: toggleFacetValue(selected[groupId], option, multi) } });
  };
  const onQueryChange = (event: UiInputChangeEvent) => {
    update({ query: event.target.value, facets: selected });
  };
  return { query, selected, toggleFacet, onQueryChange };
}

function readFacetInput(context: UiComponentContext): readonly object[] | undefined {
  const facets = context.props?.facets ?? record(context.data)?.facets;
  return Array.isArray(facets) ? facets : undefined;
}

function filterInput(context: UiComponentContext) {
  const props = context.props;
  const candidate = record(props?.selected);
  const selected =
    candidate &&
    Object.fromEntries(
      Object.entries(candidate).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
    );
  return {
    query: typeof props?.query === "string" ? props.query : "",
    onChange: typeof props?.onChange === "function" ? (props.onChange as (next: FilterState) => void) : undefined,
    selected,
  };
}

export default function FilterBarComponent({ context }: UiReactComponentProps): ReactElement {
  const placeholder = typeof context.props?.placeholder === "string" ? context.props.placeholder : t("filter-records");
  const groups = readGroups(readFacetInput(context));
  const input = filterInput(context);
  const { query, selected, toggleFacet, onQueryChange } = useFilterState(
    input.query,
    input.onChange,
    input.selected,
    groups,
  );
  const shared = { context, placeholder, groups, query, selected, onQueryChange, onToggle: toggleFacet };
  if (context.props?.collapsible === true) return <CollapsibleFilterBar {...shared} />;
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
