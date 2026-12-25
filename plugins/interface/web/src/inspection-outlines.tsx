import { useEffect, useLayoutEffect, useRef, useState, type ReactElement } from "react";
import type { UiInspection } from "@madarch/contract-ui";

type OutlineState = "active" | "hover" | "all";

interface Focus {
  readonly active?: string | undefined;
  readonly hover?: UiInspection | undefined;
}

function clampPosition(rect: UiInspection["rect"], width: number, height: number) {
  const edge = 8;
  const gap = 6;
  const maxLeft = Math.max(edge, window.innerWidth - width - edge);
  const maxTop = Math.max(edge, window.innerHeight - height - edge);
  const above = rect.top - height - gap;
  const below = rect.top + rect.height + gap;
  const rawTop = above >= edge ? above : below;
  return {
    left: Math.min(maxLeft, Math.max(edge, rect.left)),
    top: Math.min(maxTop, Math.max(edge, rawTop)),
  };
}

function outlineState(path: string, focus: Focus): OutlineState {
  if (focus.active === path) return "active";
  if (focus.hover?.path === path) return "hover";
  return "all";
}

function Outline({ rect, state }: { readonly rect: UiInspection["rect"]; readonly state: OutlineState }): ReactElement {
  const selected = state !== "all";
  return (
    <rect
      aria-hidden="true"
      data-testid="component-inspector-outline"
      data-state={state}
      x={rect.left}
      y={rect.top}
      width={rect.width}
      height={rect.height}
      rx={selected ? 3 : 0}
      fill={selected ? "var(--facet-arch-soft)" : "none"}
      stroke="var(--facet-arch)"
      strokeWidth={selected ? 2 : 1}
      {...(selected ? {} : { strokeDasharray: "4 4" })}
    />
  );
}

function useCompactLabel(): boolean {
  const [compact, setCompact] = useState(() => window.innerWidth <= 520);
  useEffect(() => {
    const update = () => {
      setCompact(window.innerWidth <= 520);
    };
    window.addEventListener("resize", update);
    return () => {
      window.removeEventListener("resize", update);
    };
  }, []);
  return compact;
}

function Label({ item, compact }: { readonly item: UiInspection; readonly compact: boolean }): ReactElement {
  const text = compact ? item.id : `${item.id} · ${item.size}`;
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState(() => clampPosition(item.rect, text.length * 7.5 + 24, 26));
  const { left, top, width, height } = item.rect;
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const box = element.getBoundingClientRect();
    setPos(clampPosition({ left, top, width, height }, box.width, box.height));
  }, [text, left, top, width, height]);
  return (
    <div
      ref={ref}
      data-testid="component-inspector-label"
      className="pointer-events-none fixed z-[71] max-w-[calc(100vw_-_16px)] truncate whitespace-nowrap rounded-[var(--radius-row)] border border-[var(--facet-arch)] bg-[var(--surface-menu)] px-2 py-1 font-mono text-meta text-ink shadow-[var(--shadow-medium)]"
      style={{ left: pos.left, top: pos.top }}
    >
      {text}
    </div>
  );
}

function Overlay({
  items,
  focus,
}: {
  readonly items: readonly UiInspection[];
  readonly focus: Focus | undefined;
}): ReactElement {
  const compact = useCompactLabel();
  const current: Focus = focus ?? {};
  const unique = new Map<string, UiInspection>();
  for (const item of items) unique.set(item.path, item);
  if (current.hover) unique.set(current.hover.path, current.hover);
  const list = [...unique.values()];
  const labelItem = current.hover ?? list.find((item) => item.path === current.active);
  return (
    <>
      <svg aria-hidden="true" className="pointer-events-none fixed inset-0 z-[69] size-full">
        {list.map((item) => (
          <Outline key={item.path} rect={item.rect} state={outlineState(item.path, current)} />
        ))}
      </svg>
      {labelItem ? <Label item={labelItem} compact={compact} /> : null}
    </>
  );
}

export function renderOutlines(items: readonly UiInspection[], focus?: Focus): ReactElement {
  return <Overlay items={items} focus={focus} />;
}
