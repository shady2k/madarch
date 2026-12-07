/**
 * The page's action on its title line (ALX-3088): a section offers a control for the line the page's H1 stands on, and the
 * header draws it at the end of that line. The registry is what keeps the two apart — the header knows no catalogue, and
 * the section that offers the control knows nothing of the header.
 *
 * A page whose sections offer none draws nothing extra: the slot exists only while an action is offered, so no empty part
 * stands beside a title with its own gap. The action itself is drawn by the section that offers it (a portal into the
 * slot), so a press that changes it — the catalogue's choice mode, for one — reads as the section's own state.
 */
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import { cn } from '@/lib/utils.js';

interface PageActions {
  /** The element the header placed on the title line, once a section offered an action. */
  readonly target: HTMLElement | null;
  /** Whether a section offers an action: the header draws its slot only then. */
  readonly present: boolean;
  readonly bind: (element: HTMLElement | null) => void;
  readonly offer: (present: boolean) => void;
}

const PageActionsContext = createContext<PageActions | null>(null);

/** The offer is read before the browser paints, so the action never stands twice in the page's first frame. */
const useOffered = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/** The page's own action registry: one action on the title line, offered by one of its sections. */
export function PageActionsProvider({ children }: { readonly children: ReactNode }) {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  const [present, setPresent] = useState(false);
  const bind = useCallback((element: HTMLElement | null) => { setTarget(element); }, []);
  const offer = useCallback((next: boolean) => { setPresent(next); }, []);
  return <PageActionsContext.Provider value={{ target, present, bind, offer }}>{children}</PageActionsContext.Provider>;
}

/**
 * The header's end of the line: the element an offered action is drawn into. It stands only when a section offered one,
 * so a page whose sections offer none keeps its title line exactly as it was.
 */
export function PageActionsMount({ className }: { readonly className?: string }) {
  const held = useContext(PageActionsContext);
  if (held === null || !held.present) return null;
  return <div ref={held.bind} className={cn('page-action', className)} data-testid="page-action" />;
}

/**
 * A section's offer of an action for its page's title line: the element the action is drawn into, or null while the page
 * holds none (a page drawn outside the frame, or the header of a page whose sections offered nothing).
 */
export function usePageAction(offered: boolean): HTMLElement | null {
  const held = useContext(PageActionsContext);
  const offer = held?.offer;
  useOffered(() => {
    if (offer === undefined) return;
    offer(offered);
    return () => { offer(false); };
  }, [offer, offered]);
  return held?.target ?? null;
}
