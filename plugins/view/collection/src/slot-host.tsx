import { useEffect, useRef, type ReactElement } from "react";
import { record, type UiComponentContext, type UiComponentNode } from "@madarch/contract-ui";
import type { FilterState } from "./use-collection.ts";

export function SlotHost({
  context,
  node,
}: {
  readonly context: UiComponentContext;
  readonly node: UiComponentNode;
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
  return <div ref={ref} />;
}

function parseFilterDetail(detail: unknown): FilterState {
  const row = record(detail);
  const query = typeof row?.query === "string" ? row.query : "";
  const rawFacets = record(row?.facets) ?? {};
  const facets: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawFacets)) {
    if (typeof v === "string") facets[k] = v;
  }
  return { query, facets };
}

export function FilterSlot({
  context,
  node,
  onChange,
}: {
  readonly context: UiComponentContext;
  readonly node: UiComponentNode;
  readonly onChange: (next: FilterState) => void;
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
    if (!el) return;
    const handler = (event: Event) => {
      onChange(parseFilterDetail((event as CustomEvent).detail));
    };
    el.addEventListener("madarch:filter-change", handler);
    return () => {
      el.removeEventListener("madarch:filter-change", handler);
    };
  }, [onChange]);
  return <div ref={ref} />;
}
