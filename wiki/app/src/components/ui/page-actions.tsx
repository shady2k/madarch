/**
 * The page's actions on its title line (ALX-3088, ALX-4138): sections offer controls for the line the page's H1 stands on,
 * and the header draws them at the end of that line in deterministic order (mode switch → fill → create). The registry
 * keeps the header and sections apart — the header knows no catalogue, and a section that offers a control knows nothing of
 * the header.
 *
 * A page whose sections offer none draws nothing extra: the slot exists only while at least one action is offered, so no
 * empty part stands beside a title with its own gap. Each action is drawn by the section that offers it (a portal into its
 * ordered slot), so DOM order, visual order and keyboard Tab order match.
 */
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { cn } from '@/lib/utils.js';

interface OfferedSlot {
  readonly key: string;
  readonly order: number;
}

export interface RecordActions {
  readonly fillKind: string | null;
  readonly openCreate: ((trigger?: HTMLElement | null) => void) | null;
}

interface PageActions {
  readonly slots: readonly OfferedSlot[];
  readonly targets: ReadonlyMap<string, HTMLElement>;
  readonly bind: (key: string, element: HTMLElement | null) => void;
  readonly offer: (key: string, present: boolean, order: number) => void;
  readonly recordActions: RecordActions;
  readonly setFillKind: (kind: string | null) => void;
  readonly setOpenCreate: (handler: (() => void) | null) => void;
}

const PageActionsContext = createContext<PageActions | null>(null);

/** The offer is read before the browser paints, so the action never stands twice in the page's first frame. */
const useOffered = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/** The page's own action registry: ordered actions on the title line, offered by its sections. */
export function PageActionsProvider({ children }: { readonly children: ReactNode }) {
  const [offers, setOffers] = useState<ReadonlyMap<string, number>>(() => new Map());
  const [targets, setTargets] = useState<ReadonlyMap<string, HTMLElement>>(() => new Map());
  const [fillKind, setFillKindState] = useState<string | null>(null);
  const [openCreate, setOpenCreateState] = useState<((trigger?: HTMLElement | null) => void) | null>(null);

  const bind = useCallback((key: string, element: HTMLElement | null) => {
    setTargets((prev) => {
      const current = prev.get(key) ?? null;
      if (current === element) return prev;
      const next = new Map(prev);
      if (element === null) next.delete(key);
      else next.set(key, element);
      return next;
    });
  }, []);

  const offer = useCallback((key: string, present: boolean, order: number) => {
    setOffers((prev) => {
      const has = prev.has(key);
      if (!present && !has) return prev;
      if (present && has && prev.get(key) === order) return prev;
      const next = new Map(prev);
      if (present) next.set(key, order);
      else next.delete(key);
      return next;
    });
  }, []);

  const setFillKind = useCallback((kind: string | null) => {
    setFillKindState((prev) => (prev === kind ? prev : kind));
  }, []);

  const setOpenCreate = useCallback((handler: (() => void) | null) => {
    setOpenCreateState(() => handler);
  }, []);

  const slots = useMemo<readonly OfferedSlot[]>(
    () => [...offers.entries()]
      .map(([key, order]) => ({ key, order }))
      .sort((a, b) => a.order - b.order || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)),
    [offers],
  );

  const recordActions = useMemo<RecordActions>(() => ({ fillKind, openCreate }), [fillKind, openCreate]);

  const value = useMemo<PageActions>(
    () => ({ slots, targets, bind, offer, recordActions, setFillKind, setOpenCreate }),
    [slots, targets, bind, offer, recordActions, setFillKind, setOpenCreate],
  );

  return <PageActionsContext.Provider value={value}>{children}</PageActionsContext.Provider>;
}

function ActionSlot({ slotKey, bind }: { readonly slotKey: string; readonly bind: (key: string, element: HTMLElement | null) => void }) {
  const ref = useCallback((el: HTMLElement | null) => { bind(slotKey, el); }, [bind, slotKey]);
  return <span ref={ref} className="contents" data-action-slot={slotKey} />;
}

/**
 * The header's end of the line: the ordered slots offered actions are drawn into. It stands only when at least one section
 * offered an action, so a page whose sections offer none keeps its title line exactly as it was.
 */
export function PageActionsMount({ className }: { readonly className?: string }) {
  const held = useContext(PageActionsContext);
  if (held === null || held.slots.length === 0) return null;
  return (
    <div className={cn('page-action', className)} data-testid="page-action">
      {held.slots.map((slot) => (
        <ActionSlot key={slot.key} slotKey={slot.key} bind={held.bind} />
      ))}
    </div>
  );
}

/**
 * A section's offer of an action for its page's title line: the slot element the action is drawn into, or null while the
 * page holds none (a page drawn outside the frame, or the header of a page whose sections offered nothing).
 */
export function usePageAction(offered: boolean, key = 'default', order = 0): HTMLElement | null {
  const held = useContext(PageActionsContext);
  const offer = held?.offer;
  useOffered(() => {
    if (offer === undefined) return;
    offer(key, offered, order);
    return () => { offer(key, false, order); };
  }, [offer, offered, key, order]);
  return held?.targets.get(key) ?? null;
}

/** Registers the page's fill-kind target so empty states can offer the same action. */
export function useRegisterFillKind(kind: string | null): void {
  const held = useContext(PageActionsContext);
  const setFillKind = held?.setFillKind;
  useEffect(() => {
    if (setFillKind === undefined) return;
    setFillKind(kind);
    return () => { setFillKind(null); };
  }, [setFillKind, kind]);
}

/** Registers the page's authored-create opener so empty states can open the same dialog. */
export function useRegisterCreateAuthored(open: ((trigger?: HTMLElement | null) => void) | null): void {
  const held = useContext(PageActionsContext);
  const setOpenCreate = held?.setOpenCreate;
  const openRef = useRef(open);
  openRef.current = open;
  const active = open !== null;
  useEffect(() => {
    if (setOpenCreate === undefined) return;
    if (!active) {
      setOpenCreate(null);
      return;
    }
    const trigger = () => { openRef.current?.(); };
    setOpenCreate(trigger);
    return () => { setOpenCreate(null); };
  }, [setOpenCreate, active]);
}

/** Reads the record-list actions registered on this page (for empty-state CTAs). */
export function useRecordActions(): RecordActions {
  const held = useContext(PageActionsContext);
  return held?.recordActions ?? { fillKind: null, openCreate: null };
}
