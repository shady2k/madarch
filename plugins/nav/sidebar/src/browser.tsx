import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import {
  hashHref,
  record,
  type UiComponentContext,
  type UiComponentNode,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { Badge, InlineGroup, ListItem, PlainList, SmallTitle, Stack, TextLink } from "@madarch/ui-primitives";

type Operations = UiComponentContext["operations"];

interface SpaceItem {
  readonly name: string;
  readonly label: string;
}

interface SpaceGroup {
  readonly space: string;
  readonly items: readonly SpaceItem[];
}

function groupBySpace(operations: Operations): readonly SpaceGroup[] {
  const map = new Map<string, SpaceItem[]>();
  for (const operation of operations) {
    const metadata = operation.collection;
    if (!metadata) continue;
    const list = map.get(metadata.space) ?? [];
    list.push({ name: operation.name, label: metadata.label });
    map.set(metadata.space, list);
  }
  return [...map.entries()].map(([space, items]) => ({ space, items }));
}

function countOf(value: unknown): number | undefined {
  const obj = record(value);
  if (typeof obj?.total === "number") return obj.total;
  const items: unknown = obj?.items ?? value;
  return Array.isArray(items) ? items.length : undefined;
}

function useSectionCounts(context: UiComponentContext, groups: readonly SpaceGroup[]): ReadonlyMap<string, number> {
  const [counts, setCounts] = useState<ReadonlyMap<string, number>>(() => new Map());
  useEffect(() => {
    let active = true;
    const ops = groups.flatMap((g) => g.items.map((i) => i.name));
    void Promise.all(
      ops.map(async (op) => {
        const res = await context.invoke(op, { limit: 1 }, context.signal).catch(() => undefined);
        return [op, countOf(res)] as const;
      }),
    ).then((pairs) => {
      if (!active) return;
      const next = new Map<string, number>();
      for (const [op, n] of pairs) {
        if (n !== undefined) next.set(op, n);
      }
      setCounts(next);
    });
    return () => {
      active = false;
    };
  }, [context, groups]);
  return counts;
}

function NavSlot({
  context,
  node,
  onSpaceChange,
}: {
  readonly context: UiComponentContext;
  readonly node: UiComponentNode;
  readonly onSpaceChange?: (space: string) => void;
}): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let active = true;
    void context.renderComponent(node, context.signal).then((el) => {
      if (active && ref.current) ref.current.replaceChildren(el);
    });
    return () => {
      active = false;
    };
  }, [context, node]);
  useEffect(() => {
    const el = ref.current;
    if (!el || !onSpaceChange) return;
    const handler = (event: Event) => {
      const detail = record((event as CustomEvent).detail);
      if (typeof detail?.space === "string") onSpaceChange(detail.space);
    };
    el.addEventListener("madarch:space-change", handler);
    return () => {
      el.removeEventListener("madarch:space-change", handler);
    };
  }, [onSpaceChange]);
  return <div ref={ref} />;
}

function SpaceSection({
  group,
  counts,
}: {
  readonly group: SpaceGroup;
  readonly counts: ReadonlyMap<string, number>;
}): ReactElement {
  return (
    <section data-space={group.space} className="space-y-1">
      <SmallTitle className="px-2 uppercase tracking-wide text-muted">{group.space}</SmallTitle>
      <PlainList>
        {group.items.map((item) => {
          const total = counts.get(item.name);
          return (
            <ListItem key={item.name}>
              <TextLink
                href={hashHref("collection", item.name)}
                className="flex items-center justify-between gap-2 rounded-[var(--radius-row)] px-2 py-1 text-small no-underline hover:bg-[var(--surface-hover)]"
              >
                <span className="truncate">{item.label}</span>
                {total !== undefined ? <Badge variant="outline">{String(total)}</Badge> : null}
              </TextLink>
            </ListItem>
          );
        })}
      </PlainList>
    </section>
  );
}

const SEARCH_NODE: UiComponentNode = {
  componentId: "ui.search",
  instanceId: "sidebar-search",
  props: { placeholder: "Поиск…", label: "Поиск" },
};

export default function SidebarNavigation({ context }: UiReactComponentProps): ReactElement {
  const groups = useMemo(() => groupBySpace(context.operations), [context.operations]);
  const [selectedSpace, setSelectedSpace] = useState("");
  const counts = useSectionCounts(context, groups);
  const spaces = useMemo(() => groups.map((g) => g.space), [groups]);
  const switcherNode = useMemo<UiComponentNode>(
    () => ({
      componentId: "ui.space-switcher",
      instanceId: "sidebar-space-switcher",
      props: { spaces, label: "Пространство", allLabel: "Все пространства" },
    }),
    [spaces],
  );
  const visible = selectedSpace ? groups.filter((g) => g.space === selectedSpace) : groups;
  if (!groups.length) return <div className="ui-sidebar" />;
  return (
    <Stack gap={3} className="ui-sidebar">
      <NavSlot context={context} node={SEARCH_NODE} />
      <NavSlot context={context} node={switcherNode} onSpaceChange={setSelectedSpace} />
      <InlineGroup gap={1}>
        <TextLink
          href="#"
          className="block w-full rounded-[var(--radius-row)] px-2 py-1 text-small font-medium no-underline hover:bg-[var(--surface-hover)]"
        >
          Главная
        </TextLink>
      </InlineGroup>
      {visible.map((group) => (
        <SpaceSection key={group.space} group={group} counts={counts} />
      ))}
    </Stack>
  );
}
