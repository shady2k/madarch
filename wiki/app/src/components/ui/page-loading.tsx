/**
 * The frame's own marks while a page's answer walks (ALX-3148, item 1 — the owner's Variant A, written once in
 * `docs/system/capabilities/product-wiki.md` and named on the kit's page): the page the reader looks at stands for a moment,
 * so an answer that comes quickly never flickers; a wait longer than that hold is stated by a thin strip at the top edge of
 * the work area, the way GitHub and Linear state one, with the page standing undimmed beneath it; and a cold open, with no
 * page yet, fills the work area with a calm spinner. Nothing here draws grey bars or the word «Загрузка…» — the strip and
 * the spinner are the whole mark.
 *
 * The numbers stand here and in the stylesheet's own rules, never in a page: the designer's verdict (`ALX-3435`) changes
 * them in these two places.
 */
import type { ReactElement } from 'react';
import { Progress } from './progress.js';

/** How long the page a reader looks at stands before the strip says the answer is late. */
export const LOADING_HOLD_MS = 300;

/**
 * The strip at the top edge of the work area: a two-pixel indeterminate bar over the column that scrolls, drawn only once
 * the wait has passed the hold. It is decoration beside the page, so it carries the frame's own word for a reader who can
 * hear it and no word on the screen.
 */
export function PageLoadingStrip({ active, label }: { readonly active: boolean; readonly label: string }): ReactElement | null {
  return active ? <Progress className="page-loading-strip" aria-label={label} data-testid="page-loading-strip" /> : null;
}

/** The cold open: a calm spinner in the centre of the work area, and nothing drawn beside it — the label is for a reader
 * who hears the page, the way `DiagramLoader` states one. */
export function PageLoading({ label }: { readonly label: string }): ReactElement {
  return (
    <div className="page-loading-cold" role="status" data-testid="page-loading">
      <span className="page-loading-spinner" aria-hidden="true" />
      <span className="ui-visually-hidden">{label}</span>
    </div>
  );
}
