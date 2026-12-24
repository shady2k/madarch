import { useSyncExternalStore } from "react";
import {
  NAVIGATION_PINS_EVENT,
  navigationViewKey,
  parseNavigationPins,
  readNavigationPins,
  toggledNavigationPins,
  writeNavigationPins,
  type UiNavigationSnapshot,
  type UiNavigationStorage,
  type WorkspaceNavigationView,
} from "@madarch/contract-ui";

const EMPTY = "[]";

function browserStorage(): UiNavigationStorage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

function subscribe(sync: () => void): () => void {
  window.addEventListener("storage", sync);
  window.addEventListener(NAVIGATION_PINS_EVENT, sync);
  return () => {
    window.removeEventListener("storage", sync);
    window.removeEventListener(NAVIGATION_PINS_EVENT, sync);
  };
}

export function usePins(scope: UiNavigationSnapshot | undefined): ReadonlySet<string> {
  const raw = useSyncExternalStore(
    subscribe,
    () => readNavigationPins(browserStorage(), scope),
    () => EMPTY,
  );
  return new Set(parseNavigationPins(raw).map(navigationViewKey));
}

export function togglePin(scope: UiNavigationSnapshot | undefined, target: WorkspaceNavigationView): void {
  const storage = browserStorage();
  const pins = parseNavigationPins(readNavigationPins(storage, scope));
  if (writeNavigationPins(storage, scope, toggledNavigationPins(pins, target))) {
    window.dispatchEvent(new Event(NAVIGATION_PINS_EVENT));
  }
}
