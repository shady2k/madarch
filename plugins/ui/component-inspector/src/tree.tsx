import { useEffect, useRef, useState, type ReactElement } from "react";
import {
  cn,
  type UiButtonProps,
  type UiComponentContext,
  type UiComponentType,
  type UiInputProps,
  type UiInspection,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

const indents = ["ps-0", "ps-2", "ps-4", "ps-6", "ps-8", "ps-10", "ps-12", "ps-14", "ps-16"];

function indent(path: string): string {
  const depth = Math.max(0, path.split(" / ").length - 1);
  return indents[Math.min(indents.length - 1, depth)] ?? "ps-0";
}

interface Repeat {
  readonly seq: string;
}

function repeated(items: readonly UiInspection[]): ReadonlyMap<string, Repeat> {
  const groups = new Map<string, UiInspection[]>();
  for (const item of items) {
    const base = item.path.replace(/\[\d+\]$/, "");
    const group = groups.get(base);
    if (group) group.push(item);
    else groups.set(base, [item]);
  }
  const result = new Map<string, Repeat>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    for (const item of group) result.set(item.path, { seq: /\[(\d+)\]$/.exec(item.path)?.[1] ?? "1" });
  }
  return result;
}

interface TreeRowProps {
  readonly Button: UiComponentType<UiButtonProps>;
  readonly item: UiInspection;
  readonly active: string | undefined;
  readonly repeat: Repeat | undefined;
  readonly select: (path: string) => void;
}

function TreeRow({ Button, item, active, repeat, select }: TreeRowProps): ReactElement {
  const current = active === item.path;
  const rowRef = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (current) rowRef.current?.scrollIntoView({ block: "nearest" });
  }, [current]);
  return (
    <li ref={rowRef} className={indent(item.path)}>
      <Button
        variant="nav"
        size="sm"
        title={item.path}
        {...(current ? { "aria-current": "true" as const } : {})}
        className={cn(
          "!py-[3px] min-w-0 text-left",
          current &&
            "!bg-[var(--facet-arch-soft)] !text-[var(--facet-arch)] hover:!bg-[var(--facet-arch-soft)] hover:!text-[var(--facet-arch)]",
        )}
        onClick={() => {
          select(item.path);
        }}
      >
        <span className="truncate font-mono text-code">{item.id}</span>
        {repeat ? <span className="ml-auto shrink-0 font-mono text-meta text-muted">№{repeat.seq}</span> : null}
      </Button>
    </li>
  );
}

interface TreeProps {
  readonly context: UiComponentContext;
  readonly items: readonly UiInspection[];
  readonly active: string | undefined;
  readonly select: (path: string) => void;
}

function TreeHeading({ count }: { readonly count: string }): ReactElement {
  return (
    <div className="flex items-center justify-between gap-2">
      <h2 className="m-0 text-small font-semibold text-ink">{t("components")}</h2>
      <span data-testid="component-inspector-count" className="shrink-0 font-mono text-meta text-muted tabular-nums">
        {count}
      </span>
    </div>
  );
}

function matching(items: readonly UiInspection[], query: string): readonly UiInspection[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return items;
  return items.filter((item) => item.id.toLowerCase().includes(needle) || item.path.toLowerCase().includes(needle));
}

export function Tree({ context, items, active, select }: TreeProps): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const Input = context.component<UiInputProps>("ui.input");
  const [query, setQuery] = useState("");
  const visible = matching(items, query);
  const repeats = repeated(items);
  const count = query.trim() ? `${String(visible.length)} / ${String(items.length)}` : String(items.length);
  return (
    <>
      <TreeHeading count={count} />
      <Input
        type="search"
        className="mt-2 shrink-0"
        aria-label={t("search")}
        placeholder={t("search")}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
        }}
      />
      <ul className="m-0 mt-2 flex list-none flex-col gap-0.5 p-0 min-[841px]:min-h-0 min-[841px]:overflow-auto">
        {visible.map((item) => (
          <TreeRow
            key={item.path}
            Button={Button}
            item={item}
            active={active}
            repeat={repeats.get(item.path)}
            select={select}
          />
        ))}
      </ul>
    </>
  );
}
