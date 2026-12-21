import type { ReactElement } from "react";
import type { UiButtonProps, UiComponentContext, UiInputProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import type { CatalogArea, CatalogEntry } from "./model.ts";
import { AreaChevron, EntryRow } from "./entry-row.tsx";
import type { CatalogState } from "./state.ts";

function areaHint(items: readonly CatalogEntry[]): string {
  const head = items
    .slice(0, 5)
    .map((item) => item.label)
    .join(" · ");
  const extra = items.length - 5;
  return extra > 0 ? `${head} ${t("more-types", { extra })}` : head;
}

function sectionGroups(items: readonly CatalogEntry[]): readonly (readonly [string, readonly CatalogEntry[]])[] {
  const map = new Map<string, CatalogEntry[]>();
  for (const item of items) {
    const bucket = map.get(item.section) ?? [];
    bucket.push(item);
    map.set(item.section, bucket);
  }
  return [...map.entries()];
}

export function SectionEntries({
  context,
  items,
  selectedOp,
  onSelect,
}: {
  readonly context: UiComponentContext;
  readonly items: readonly CatalogEntry[];
  readonly selectedOp: string;
  readonly onSelect: (entry: CatalogEntry) => void;
}): ReactElement {
  return (
    <>
      {sectionGroups(items).map(([section, entries]) => (
        <div key={section || "default"}>
          {section ? (
            <div className="mb-1 mt-3 text-[var(--fs-small)] font-medium text-secondary first:mt-0">{section}</div>
          ) : null}
          {entries.map((entry) => (
            <EntryRow
              key={entry.listOp}
              context={context}
              entry={entry}
              selected={entry.listOp === selectedOp}
              onSelect={() => {
                onSelect(entry);
              }}
            />
          ))}
        </div>
      ))}
    </>
  );
}

const AREA_BTN =
  "grid min-h-[52px] w-full grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-0.5 rounded-none px-0.5 py-2.5 text-left min-[1180px]:px-1.5 min-[1180px]:py-2";
const HINT_CLS =
  "col-start-2 col-end-4 truncate text-[var(--fs-small)] font-normal text-secondary max-[1179px]:whitespace-normal max-[1179px]:[overflow-wrap:anywhere]";

export function AreaDisclosure({
  context,
  area,
  open,
  selectedOp,
  onToggle,
  onSelect,
}: {
  readonly context: UiComponentContext;
  readonly area: CatalogArea;
  readonly open: boolean;
  readonly selectedOp: string;
  readonly onToggle: () => void;
  readonly onSelect: (entry: CatalogEntry) => void;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div className="border-b border-line">
      <Button variant="ghost" size="content" aria-expanded={open} onClick={onToggle} className={AREA_BTN}>
        <AreaChevron context={context} open={open} />
        <span className="text-[var(--fs-body)] font-medium text-ink">{area.label}</span>
        <span className="tabular-nums text-[var(--fs-small)] text-secondary">{String(area.items.length)}</span>
        {!open ? <span className={HINT_CLS}>{areaHint(area.items)}</span> : null}
      </Button>
      {open ? (
        <div className="pb-3.5 pl-3 min-[1180px]:pl-5">
          <SectionEntries context={context} items={area.items} selectedOp={selectedOp} onSelect={onSelect} />
        </div>
      ) : null}
    </div>
  );
}

const BAR_CLS = "mb-3 grid grid-cols-[1fr_auto] items-center gap-2.5 min-[741px]:flex min-[741px]:flex-nowrap";

function AreaToggleButton(p: { readonly context: UiComponentContext; readonly state: CatalogState }): ReactElement {
  const Button = p.context.component<UiButtonProps>("ui.button");
  return (
    <div className="min-[1180px]:hidden">
      <Button
        variant="outline"
        size="sm"
        aria-expanded={p.state.menuOpen}
        onClick={() => {
          p.state.setMenuOpen((prev) => !prev);
        }}
      >
        {`${p.state.areaTitle} ▾`}
      </Button>
    </div>
  );
}

export function CatalogToolbar({
  context,
  state,
  total,
}: {
  readonly context: UiComponentContext;
  readonly state: CatalogState;
  readonly total: number;
}): ReactElement {
  const Input = context.component<UiInputProps>("ui.input");
  const searchChange = (event: { target: { value: string } }) => {
    state.setQuery(event.target.value);
    state.setDetailOpen(false);
  };
  return (
    <div className={BAR_CLS}>
      <Input
        type="search"
        aria-label={t("search-placeholder")}
        placeholder={t("search-placeholder")}
        value={state.query}
        className="col-span-2 min-w-0 min-[741px]:max-w-[460px] min-[741px]:flex-1"
        onChange={searchChange}
      />
      <AreaToggleButton context={context} state={state} />
      <span className="justify-self-end whitespace-nowrap tabular-nums text-[var(--fs-small)] text-secondary">
        {t("count-summary", { shown: state.visible.length, total })}
      </span>
    </div>
  );
}
