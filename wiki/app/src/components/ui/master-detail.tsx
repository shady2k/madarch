/**
 * The master-detail page (ALX-3088): a page's filters stand in one panel across the width and stay at the top while the
 * page scrolls, the list of the groups the page's own tree holds stands at its left, and the content of the chosen group
 * fills the rest.
 *
 * The layout knows nothing of what it lists — not a kind, an address or a fill. It takes a panel, a list of groups with
 * their counts and the content the page draws, and it is the page's own file that names the areas and the rows. Below
 * 1180 px the group list gives way to whatever choice the page puts in its panel (a select, in the catalogue), and the
 * content takes the whole width; below 640 px the page's search may take a row of its own, which the page says with
 * `master-detail-search` on its own field.
 */
import { useLayoutEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type ReactElement, type ReactNode } from 'react';
import { cn } from '@/lib/utils.js';
import { FilterBar } from './filter-bar.js';

/** One group of the list: its name as the page reads it, the word the reader knows it by, and how many rows match in it. */
export interface MasterDetailGroup {
  readonly id: string;
  readonly label: string;
  readonly count: number;
}

/**
 * Move focus between the items of a list with the arrow keys, Home and End: one rule for the group list and the rows the
 * page draws, so a reader walks a long catalogue without reaching for the mouse. The items are the elements the selector
 * names inside the container the key was pressed in; focus lands on the item the reader came from, even when it stands on
 * a control inside it. A control the page draws in a row of its own — the catalogue's details, whose row carries
 * `data-details-for` with the key its kind row states as `data-kind` — walks from that row, never from the list's end
 * (ALX-3097).
 */
export function rovingFocus(event: ReactKeyboardEvent<HTMLElement>, selector: string): void {
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>(selector)];
  if (items.length === 0) return;
  const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const described = focused?.closest<HTMLElement>('[data-details-for]')?.dataset['detailsFor'] ?? null;
  const from = focused === null
    ? null
    : focused.closest<HTMLElement>(selector) ?? (described === null ? null : items.find((item) => item.dataset['kind'] === described) ?? null);
  const at = from === null ? -1 : items.indexOf(from);
  const last = items.length - 1;
  let next: number;
  if (event.key === 'ArrowDown') next = at < 0 ? 0 : Math.min(last, at + 1);
  else if (event.key === 'ArrowUp') next = at < 0 ? last : Math.max(0, at - 1);
  else if (event.key === 'Home') next = 0;
  else if (event.key === 'End') next = last;
  else return;
  event.preventDefault();
  items[next]?.focus();
}

export interface MasterDetailProps {
  /** A line the page states above its filters (its own introduction), which scrolls away with the page. */
  readonly lead?: ReactNode;
  /** The filters the page draws, across the width and stuck to the top of the page's scrolling area. */
  readonly panel: ReactNode;
  /** The groups the page's list holds: its first entry is the whole tree («Все области»), whose id is `allKey`. */
  readonly groups: readonly MasterDetailGroup[];
  /** The id of the group the reader chose, or `allKey` for the whole tree. */
  readonly selected: string;
  readonly onSelect: (id: string) => void;
  /** The id of the group that stands for everything, and its own word. */
  readonly allKey?: string;
  readonly allLabel: string;
  /** The list's accessible name. */
  readonly label: string;
  /** A class for the page's own parts of the layout (its filter fields' widths, for one). */
  readonly className?: string;
  readonly children: ReactNode;
}

export function MasterDetail({ lead, panel, groups, selected, onSelect, allKey = '', allLabel, label, className, children }: MasterDetailProps): ReactElement {
  const root = useRef<HTMLDivElement>(null);
  const filters = useRef<HTMLDivElement>(null);
  // The list of groups stands under the panel's real height, including the lines the panel wraps into: a measured value,
  // never a guess, because a wrapped panel is taller than one line and a fixed offset would hide the first group.
  useLayoutEffect(() => {
    const box = filters.current;
    const frame = root.current;
    if (box === null || frame === null) return;
    const measure = (): void => { frame.style.setProperty('--master-detail-panel', `${String(box.offsetHeight)}px`); };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => { observer.disconnect(); };
  }, []);
  const rows = [{ id: allKey, label: allLabel, count: groups.reduce((sum, group) => sum + group.count, 0) }, ...groups];
  return (
    <div ref={root} className={cn('master-detail', className)} data-testid="master-detail">
      {lead === undefined ? null : <div className="master-detail-lead">{lead}</div>}
      <div ref={filters} className="master-detail-filters" data-testid="master-detail-filters">
        <FilterBar className="master-detail-panel">{panel}</FilterBar>
      </div>
      <div className="master-detail-body">
        <nav
          className="master-detail-groups"
          aria-label={label}
          data-testid="master-detail-groups"
          onKeyDown={(event) => { rovingFocus(event, '[data-master-item]'); }}
        >
          <ul className="master-detail-list">
            {rows.map((row) => (
              <li key={row.id === allKey ? '\u0000all' : row.id}>
                <button
                  type="button"
                  className="master-detail-item"
                  data-master-item
                  data-testid="master-detail-row"
                  data-group={row.id}
                  aria-current={selected === row.id ? 'true' : undefined}
                  onClick={() => { onSelect(row.id); }}
                >
                  <span className="master-detail-label">{row.label}</span>
                  <span className="master-detail-count" data-testid="master-detail-count">{row.count}</span>
                </button>
              </li>
            ))}
          </ul>
        </nav>
        <div className="master-detail-content" data-testid="master-detail-content">{children}</div>
      </div>
    </div>
  );
}
