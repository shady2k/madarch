import { t } from "./messages.ts";
import { useRef, useState, type ReactElement } from "react";
import { record, type UiReactComponentProps } from "@madarch/contract-ui";
import { Button, FACET_CLASSES, InlineGroup, Input, Metadata, Stack, cn, facetForGroup } from "@madarch/ui-primitives";

interface FacetGroup {
  readonly id: string;
  readonly label: string;
  readonly options: readonly string[];
}

function parseFacetGroup(raw: unknown): FacetGroup | undefined {
  const row = record(raw);
  if (!row || typeof row.id !== "string" || typeof row.label !== "string") return undefined;
  const options = Array.isArray(row.options) ? row.options.filter((o): o is string => typeof o === "string") : [];
  return { id: row.id, label: row.label, options };
}

function readGroups(raw: unknown): readonly FacetGroup[] {
  return Array.isArray(raw) ? raw.map(parseFacetGroup).filter((g): g is FacetGroup => g !== undefined) : [];
}

function FacetRow({
  group,
  activeValue,
  onToggle,
}: {
  group: FacetGroup;
  activeValue: string | undefined;
  onToggle: (groupId: string, option: string) => void;
}): ReactElement {
  const facetKey = facetForGroup(group.id);
  const chipClass = facetKey ? FACET_CLASSES[facetKey] : "";
  return (
    <InlineGroup gap={1} className="items-center">
      <Metadata>{group.label}:</Metadata>
      {group.options.map((option) => {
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
            {option}
          </Button>
        );
      })}
    </InlineGroup>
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

export default function FilterBarComponent({ context }: UiReactComponentProps): ReactElement {
  const placeholder = typeof context.props?.placeholder === "string" ? context.props.placeholder : t("filter-records");
  const groups = readGroups(context.props?.facets ?? record(context.data)?.facets);
  const [query, setQuery] = useState(() => (typeof context.props?.query === "string" ? context.props.query : ""));
  const [selected, setSelected] = useState<Readonly<Record<string, string>>>({});
  const rootRef = useRef<HTMLDivElement>(null);

  const toggleFacet = (groupId: string, option: string) => {
    const next = { ...selected, [groupId]: selected[groupId] === option ? "" : option };
    setSelected(next);
    emitFilter(rootRef.current, context.instanceId, query, next);
  };

  return (
    <div
      ref={rootRef}
      className="ui-filter-bar rounded-[var(--radius-card)] border border-line bg-[var(--surface-subtle)] p-3"
    >
      <Stack gap={2}>
        <Input
          type="search"
          aria-label={placeholder}
          placeholder={placeholder}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            emitFilter(rootRef.current, context.instanceId, event.target.value, selected);
          }}
        />
        {groups.map((group) => (
          <FacetRow key={group.id} group={group} activeValue={selected[group.id]} onToggle={toggleFacet} />
        ))}
      </Stack>
    </div>
  );
}
