import { useSyncExternalStore } from "react";
import {
  DEFAULT_COLLECTION_VIEW,
  record,
  type UiNavigationSnapshot,
  type WorkspaceNavigationView,
} from "@madarch/contract-ui";

const KEY = "madarch.sidebar.pins";
const EVENT = "madarch-sidebar-pins";
const EMPTY = "[]";

export const pinKey = ({ operation, view }: WorkspaceNavigationView): string => JSON.stringify([operation, view]);

function storageKey(scope: UiNavigationSnapshot | undefined): string {
  return scope ? `${KEY}:${JSON.stringify([scope.workspaceId, scope.principalId])}` : KEY;
}

function read(key: string): string {
  try {
    return localStorage.getItem(key) ?? EMPTY;
  } catch {
    return EMPTY;
  }
}

function parse(value: string): readonly WorkspaceNavigationView[] {
  try {
    const raw: unknown = JSON.parse(value);
    if (Array.isArray(raw))
      return (raw as unknown[]).flatMap((item) => {
        if (typeof item === "string") return [{ operation: item, view: DEFAULT_COLLECTION_VIEW }];
        const pair = record(item);
        return typeof pair?.operation === "string" && typeof pair.view === "string"
          ? [{ operation: pair.operation, view: pair.view }]
          : [];
      });
  } catch {
    /* Stale browser data does not break navigation. */
  }
  return [];
}

function subscribe(sync: () => void): () => void {
  window.addEventListener("storage", sync);
  window.addEventListener(EVENT, sync);
  return () => {
    window.removeEventListener("storage", sync);
    window.removeEventListener(EVENT, sync);
  };
}

export function usePins(scope: UiNavigationSnapshot | undefined): ReadonlySet<string> {
  const key = storageKey(scope);
  const raw = useSyncExternalStore(
    subscribe,
    () => read(key),
    () => EMPTY,
  );
  return new Set(parse(raw).map(pinKey));
}

export function togglePin(scope: UiNavigationSnapshot | undefined, target: WorkspaceNavigationView): void {
  const key = storageKey(scope);
  const pins = new Map(parse(read(key)).map((item) => [pinKey(item), item]));
  if (!pins.delete(pinKey(target))) pins.set(pinKey(target), target);
  try {
    localStorage.setItem(key, JSON.stringify([...pins.values()]));
    window.dispatchEvent(new Event(EVENT));
  } catch {
    /* Restricted storage does not break navigation. */
  }
}
