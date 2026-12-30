import { t } from "./messages.ts";
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type AnchorHTMLAttributes,
  type ReactElement,
  type ReactNode,
} from "react";
import {
  cn,
  hashHref,
  searchCommands,
  type UiButtonProps,
  objectHrefForOperation,
  type UiComponentContext,
  type UiInlineContentProps,
  type UiInputProps,
  type UiReactComponentProps,
  type UiSearchProps,
} from "@madarch/contract-ui";
import { filterHits, groupLabel, hitsFromData, loadHitsFromOperations, type SearchHit } from "./search.ts";

function propString(raw: UiSearchProps, key: "placeholder" | "label" | "query", fallback: string): string {
  const value = raw[key];
  return typeof value === "string" && value.trim() ? value : fallback;
}
const propLimit = (raw: UiSearchProps): number =>
  typeof raw.limit === "number" && Number.isInteger(raw.limit) && raw.limit > 0 ? raw.limit : 20;
function hitHref(hit: SearchHit, operations: UiComponentContext["operations"]): string | undefined {
  if (hit.href) return hit.href;
  if (hit.operation && hit.id) return objectHrefForOperation(operations, hit.operation, hit.id);
  return hit.operation ? hashHref("operation", hit.operation) : undefined;
}

const RESULT_LINK_BASE = "block rounded-[var(--radius-row)] px-2 py-1.5 no-underline [overflow-wrap:anywhere]";

export function SearchResultLink({
  active,
  className,
  ...props
}: AnchorHTMLAttributes<HTMLAnchorElement> & { readonly active: boolean }): ReactElement {
  return (
    <a
      className={cn(
        RESULT_LINK_BASE,
        active
          ? "bg-[var(--surface-active)] text-ink"
          : "text-secondary hover:bg-[var(--surface-hover)] hover:text-ink",
        className,
      )}
      {...props}
    />
  );
}

function renderInlineText(context: UiComponentContext, value: string): ReactNode {
  if (!context.hasReactComponent?.("ui.inline-content")) return value;
  const InlineContent = context.component<UiInlineContentProps>("ui.inline-content");
  return <InlineContent source={value} className="[font-size:inherit] [line-height:inherit] [color:inherit]" />;
}

type HitRowProps = {
  readonly context: UiComponentContext;
  readonly hit: SearchHit;
  readonly active: boolean;
  readonly operations: UiComponentContext["operations"];
  readonly onSelect: () => void;
  readonly onHover: () => void;
};
function HitRow({ context, hit, active, operations, onSelect, onHover }: HitRowProps): ReactElement {
  const href = hitHref(hit, operations);
  const body = (
    <>
      <span className="block break-words">{renderInlineText(context, hit.title)}</span>
      {hit.snippet ? (
        <span className="block break-words text-small text-muted">{renderInlineText(context, hit.snippet)}</span>
      ) : null}
    </>
  );
  return (
    <li data-search-kind={hit.kind}>
      {href ? (
        <SearchResultLink
          href={href}
          active={active}
          aria-current={active ? "true" : undefined}
          onClick={onSelect}
          onMouseEnter={onHover}
        >
          {body}
        </SearchResultLink>
      ) : (
        <span
          className={cn(RESULT_LINK_BASE, active ? "bg-[var(--surface-active)] text-ink" : "text-secondary")}
          onMouseEnter={onHover}
        >
          {body}
        </span>
      )}
    </li>
  );
}

type HitGroupProps = {
  readonly context: UiComponentContext;
  readonly groupKey: string;
  readonly title: string;
  readonly items: readonly SearchHit[];
  readonly startIndex: number;
  readonly activeIndex: number;
  readonly operations: UiComponentContext["operations"];
  readonly onSelect: () => void;
  readonly onHover: (index: number) => void;
};
function HitGroup({
  context,
  groupKey,
  title,
  items,
  startIndex,
  activeIndex,
  operations,
  onSelect,
  onHover,
}: HitGroupProps): ReactElement {
  return (
    <section data-search-group={groupKey}>
      <p className="mb-1 mt-2 px-2 text-small uppercase tracking-wide text-muted first:mt-0">{title}</p>
      <ul className="m-0 list-none p-0">
        {items.map((hit, idx) => (
          <HitRow
            key={`${hit.id ?? hit.title}-${String(idx)}`}
            context={context}
            hit={hit}
            active={activeIndex === startIndex + idx}
            operations={operations}
            onSelect={onSelect}
            onHover={() => {
              onHover(startIndex + idx);
            }}
          />
        ))}
      </ul>
    </section>
  );
}

function resultsPanelClass(floating: boolean): string {
  return floating
    ? "shell-search-results absolute right-0 top-full z-50 mt-1.5 max-h-[70vh] w-[min(28rem,92vw)] overflow-y-auto overflow-x-hidden rounded-[var(--radius-card)] border border-line bg-page p-2 text-left shadow-[var(--shadow-high)]"
    : "mt-1.5 rounded-[var(--radius-card)] border border-line bg-page p-2 text-left";
}

type GroupedHits = {
  readonly groupKey: string;
  readonly label: string;
  readonly items: SearchHit[];
  readonly startIndex: number;
};
function groupMatches(
  matches: readonly SearchHit[],
  operations: UiComponentContext["operations"],
): readonly GroupedHits[] {
  const grouped = new Map<string, { label: string; items: SearchHit[] }>();
  for (const hit of matches) {
    const existing = grouped.get(hit.groupKey);
    if (existing) existing.items.push(hit);
    else grouped.set(hit.groupKey, { label: groupLabel(hit, operations), items: [hit] });
  }
  let startIndex = 0;
  return [...grouped].map(([groupKey, group]) => {
    const start = startIndex;
    startIndex += group.items.length;
    return { groupKey, label: group.label, items: group.items, startIndex: start };
  });
}

type ResultsPanelProps = {
  readonly context: UiComponentContext;
  readonly query: string;
  readonly matches: readonly SearchHit[];
  readonly activeIndex: number;
  readonly operations: UiComponentContext["operations"];
  readonly floating: boolean;
  readonly onSelect: () => void;
  readonly onHover: (index: number) => void;
};
function ResultsPanel({
  context,
  query,
  matches,
  activeIndex,
  operations,
  floating,
  onSelect,
  onHover,
}: ResultsPanelProps): ReactElement | null {
  if (!query.trim()) return null;
  const containerClass = resultsPanelClass(floating);
  if (!matches.length) {
    return (
      <div className={containerClass}>
        <p className="m-0 px-2 py-1 text-small text-muted">{t("no-results-found")}</p>
      </div>
    );
  }
  return (
    <div className={containerClass}>
      {groupMatches(matches, operations).map((group) => (
        <HitGroup
          key={group.groupKey}
          context={context}
          groupKey={group.groupKey}
          title={group.label}
          items={group.items}
          startIndex={group.startIndex}
          activeIndex={activeIndex}
          operations={operations}
          onSelect={onSelect}
          onHover={onHover}
        />
      ))}
    </div>
  );
}

function useSearchHits(
  context: UiComponentContext,
  active: boolean,
  raw: UiSearchProps,
): readonly SearchHit[] | undefined {
  const glossaryOp = typeof raw.glossaryOperation === "string" ? raw.glossaryOperation : undefined;
  const [hits, setHits] = useState<readonly SearchHit[] | undefined>(() =>
    context.data !== undefined
      ? hitsFromData(context.data, glossaryOp, raw.collections, context.operations)
      : undefined,
  );
  const ctxRef = useRef(context);
  const rawRef = useRef(raw);
  ctxRef.current = context;
  rawRef.current = raw;
  useEffect(() => {
    if (hits !== undefined || !active) return;
    const controller = new AbortController();
    void loadHitsFromOperations(ctxRef.current, controller.signal, rawRef.current).then((loaded) => {
      if (!controller.signal.aborted) setHits(loaded);
    });
    return () => {
      controller.abort();
    };
  }, [active, context.operations, hits]);
  return hits;
}

function Commands({ context, query, onSelect }: { context: UiComponentContext; query: string; onSelect: () => void }) {
  const Button = context.component<UiButtonProps>("ui.button");
  const commands = useSyncExternalStore(searchCommands.subscribe, searchCommands.read);
  const matches = commands.filter((command) => command.label().toLowerCase().includes(query.trim().toLowerCase()));
  if (!matches.length) return null;
  return (
    <div className="ui-search-commands grid bg-page p-2">
      {matches.map((command) => (
        <Button
          key={command.id}
          variant="ghost"
          onClick={() => {
            onSelect();
            command.run();
          }}
        >
          {command.label()}
        </Button>
      ))}
    </div>
  );
}

function activeStep(key: string, current: number, count: number): number | undefined {
  if (count === 0) return undefined;
  if (key === "ArrowDown") return (current + 1 + count) % count;
  if (key === "ArrowUp") return current <= 0 ? count - 1 : (current - 1) % count;
  return undefined;
}

function openHref(href: string): void {
  if (href.startsWith("#")) window.location.hash = href.slice(1);
  else window.location.assign(href);
}

type SearchKeyOptions = {
  readonly matches: readonly SearchHit[];
  readonly active: number;
  readonly operations: UiComponentContext["operations"];
  readonly onSelect: () => void;
  readonly onActiveChange: (index: number) => void;
};
function handleSearchKey(
  event: { readonly key: string; preventDefault: () => void },
  { matches, active, operations, onSelect, onActiveChange }: SearchKeyOptions,
): void {
  const next = activeStep(event.key, active, matches.length);
  if (next !== undefined) {
    event.preventDefault();
    onActiveChange(next);
    return;
  }
  if (event.key !== "Enter" || active < 0) return;
  const hit = matches[active];
  const href = hit ? hitHref(hit, operations) : undefined;
  if (!href) return;
  event.preventDefault();
  onSelect();
  openHref(href);
}

function useSearchDismiss(
  rootRef: { readonly current: HTMLDivElement | null },
  onDismiss: () => void,
  onNavigate: () => void,
): void {
  const dismissRef = useRef(onDismiss);
  const navigateRef = useRef(onNavigate);
  dismissRef.current = onDismiss;
  navigateRef.current = onNavigate;
  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      const root = rootRef.current;
      if (root && event.target instanceof Node && !root.contains(event.target)) dismissRef.current();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") dismissRef.current();
    };
    const handleNavigate = () => {
      navigateRef.current();
    };
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("hashchange", handleNavigate);
    window.addEventListener("popstate", handleNavigate);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("hashchange", handleNavigate);
      window.removeEventListener("popstate", handleNavigate);
    };
  }, [rootRef]);
}

function useSearchKeyHandler(opts: SearchKeyOptions & { readonly isOpen: boolean; readonly onClose: () => void }) {
  return (event: { readonly key: string; preventDefault: () => void }): void => {
    if (event.key === "Escape") {
      if (opts.isOpen) {
        event.preventDefault();
        opts.onClose();
      }
      return;
    }
    handleSearchKey(event, opts);
  };
}

function useSearchState(context: UiComponentContext, raw: UiSearchProps) {
  const [query, setQuery] = useState(() => propString(raw, "query", ""));
  const [activeIndex, setActiveIndex] = useState(-1);
  const [open, setOpen] = useState(() => Boolean(propString(raw, "query", "").trim()));
  const rootRef = useRef<HTMLDivElement>(null);
  const hits = useSearchHits(context, open && Boolean(query.trim()), raw);
  const matches = open && hits && query.trim() ? filterHits(hits, query, propLimit(raw)) : [];
  const active = activeIndex >= 0 && activeIndex < matches.length ? activeIndex : -1;
  useEffect(() => {
    setActiveIndex(-1);
  }, [hits]);
  return { query, setQuery, activeIndex, setActiveIndex, open, setOpen, rootRef, matches, active };
}

function useSearchController(context: UiComponentContext, raw: UiSearchProps) {
  const s = useSearchState(context, raw);
  const close = () => {
    s.setOpen(false);
    s.setActiveIndex(-1);
  };
  const closeAndNotify = () => {
    close();
    raw.onNavigate?.();
  };
  const clear = () => {
    s.setQuery("");
    closeAndNotify();
  };
  useSearchDismiss(
    s.rootRef,
    () => {
      if (s.open) closeAndNotify();
    },
    clear,
  );
  const onKeyDown = useSearchKeyHandler({
    isOpen: s.open || Boolean(raw.commandsOpen),
    matches: s.matches,
    active: s.active,
    operations: context.operations,
    onSelect: clear,
    onClose: closeAndNotify,
    onActiveChange: s.setActiveIndex,
  });
  const change = (value: string) => {
    s.setQuery(value);
    s.setOpen(Boolean(value.trim()));
    s.setActiveIndex(-1);
  };
  const focus = () => {
    if (s.query.trim()) s.setOpen(true);
  };
  return { ...s, change, focus, clear, onKeyDown };
}

function SearchDropdown({
  context,
  commandsOpen,
  shellSearch,
  search,
}: {
  readonly context: UiComponentContext;
  readonly commandsOpen: boolean;
  readonly shellSearch: boolean;
  readonly search: ReturnType<typeof useSearchController>;
}): ReactElement | null {
  if (!commandsOpen && !search.open) return null;
  return (
    <div className={commandsOpen ? "absolute inset-x-0 top-full z-50" : ""}>
      {commandsOpen ? <Commands context={context} query={search.query} onSelect={search.clear} /> : null}
      {search.open ? (
        <div className="ui-search-results" aria-live="polite">
          <ResultsPanel
            context={context}
            query={search.query}
            matches={search.matches}
            activeIndex={search.active}
            operations={context.operations}
            floating={shellSearch}
            onSelect={search.clear}
            onHover={search.setActiveIndex}
          />
        </div>
      ) : null}
    </div>
  );
}

export default function SearchComponent({ context, props }: UiReactComponentProps<UiSearchProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiSearchProps;
  const shellSearch = raw.shellSearch ?? true;
  const search = useSearchController(context, raw);
  const Input = context.component<UiInputProps>("ui.input");
  return (
    <div ref={search.rootRef} className="ui-search relative w-full min-w-0">
      <Input
        id={`ui-search-${context.instanceId}`}
        type="search"
        shellSearch={shellSearch}
        placeholder={propString(raw, "placeholder", t("search-pages-and-entities"))}
        aria-label={propString(raw, "label", t("search"))}
        data-testid="top-search"
        value={search.query}
        onFocus={search.focus}
        onChange={(event) => {
          search.change(event.target.value);
        }}
        onKeyDown={search.onKeyDown}
      />
      <SearchDropdown
        context={context}
        commandsOpen={Boolean(raw.commandsOpen)}
        shellSearch={shellSearch}
        search={search}
      />
    </div>
  );
}
