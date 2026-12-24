import { parseNavigation } from "@madarch/contract-workspace-state";
import { record, type UiNavigationSnapshot, type UiTabState } from "@madarch/contract-ui";
import { invoke } from "./operations-client.ts";
import { useCallback, useEffect, useMemo, useState } from "react";
import { pageAllowed } from "./slot-routes.ts";
import type { loadSlots } from "./slots.ts";
import { translateNavPages } from "./translate-operations.ts";
import type { useWorkspaceOperations } from "./workspace-operations.ts";

import { parseWorkspaceHash, type HashState } from "./workspace-hash.ts";
export { useLegacyObjectNormalize, useShellScroll, useTabScrollSync } from "./workspace-hash.ts";

export function useHashState() {
  const [hashState, setHashState] = useState<HashState>(() => parseWorkspaceHash(location.hash));
  const syncHash = useCallback(() => {
    const rawHash = location.hash;
    setHashState((prev) => (prev.rawHash === rawHash ? prev : parseWorkspaceHash(rawHash)));
  }, []);
  useEffect(() => {
    window.addEventListener("hashchange", syncHash);
    window.addEventListener("popstate", syncHash);
    return () => {
      window.removeEventListener("hashchange", syncHash);
      window.removeEventListener("popstate", syncHash);
    };
  }, [syncHash]);
  return { hashState, syncHash };
}

const RESERVED_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const EMPTY_TITLES: Readonly<Record<string, string>> = {};
const EMPTY_TAB_STATES: Readonly<Record<string, UiTabState>> = {};

interface ScopedMap<T> {
  readonly scope: number;
  readonly map: Readonly<Record<string, T>>;
}

export function usePageTitles(scope: number, enabled: boolean) {
  const [state, setState] = useState<ScopedMap<string>>({ scope, map: EMPTY_TITLES });
  useEffect(() => {
    setState((prev) => (prev.scope >= scope ? prev : { scope, map: EMPTY_TITLES }));
  }, [scope]);
  const setPageTitle = useCallback(
    (routeKey: string, title: string) => {
      if (!enabled || !routeKey || RESERVED_KEYS.has(routeKey) || !title.trim()) return;
      const trimmed = title.trim();
      setState((prev) => {
        if (prev.scope > scope) return prev;
        const base = prev.scope === scope ? prev.map : EMPTY_TITLES;
        return base[routeKey] === trimmed ? prev : { scope, map: { ...base, [routeKey]: trimmed } };
      });
    },
    [scope, enabled],
  );
  const clearPageTitle = useCallback(
    (routeKey: string) => {
      if (!routeKey || RESERVED_KEYS.has(routeKey)) return;
      setState((prev) => {
        if (prev.scope !== scope || !Object.hasOwn(prev.map, routeKey)) return prev;
        return { scope, map: Object.fromEntries(Object.entries(prev.map).filter(([k]) => k !== routeKey)) };
      });
    },
    [scope],
  );
  const pageTitles = enabled && state.scope === scope ? state.map : EMPTY_TITLES;
  return { pageTitles, setPageTitle, clearPageTitle };
}

export function useTabStates(scope: number, enabled: boolean, activeKey: string | undefined) {
  const [state, setState] = useState<ScopedMap<UiTabState>>({ scope, map: EMPTY_TAB_STATES });
  useEffect(() => {
    setState((prev) => (prev.scope >= scope ? prev : { scope, map: EMPTY_TAB_STATES }));
  }, [scope]);
  const setTabStateFor = useCallback(
    (key: string, patch: Partial<UiTabState>) => {
      if (!enabled || !key || RESERVED_KEYS.has(key)) return;
      setState((prev) => {
        if (prev.scope > scope) return prev;
        const base = prev.scope === scope ? prev.map : EMPTY_TAB_STATES;
        return { scope, map: { ...base, [key]: { ...(base[key] ?? {}), ...patch } } };
      });
    },
    [scope, enabled],
  );
  const setTabState = useCallback(
    (patch: Partial<UiTabState>) => {
      if (activeKey) setTabStateFor(activeKey, patch);
    },
    [activeKey, setTabStateFor],
  );
  const clearTabState = useCallback(
    (key: string) => {
      if (!key || RESERVED_KEYS.has(key)) return;
      setState((prev) => {
        if (prev.scope !== scope || !Object.hasOwn(prev.map, key)) return prev;
        return { scope, map: Object.fromEntries(Object.entries(prev.map).filter(([k]) => k !== key)) };
      });
    },
    [scope],
  );
  const tabStates = enabled && state.scope === scope ? state.map : EMPTY_TAB_STATES;
  const tabState = activeKey ? tabStates[activeKey] : undefined;
  return { tabState, tabStates, setTabState, setTabStateFor, clearTabState };
}

export function useWorkspaceExtra<T extends Readonly<Record<string, unknown>>>(fields: T): T {
  const vals = Object.values(fields);
  return useMemo(() => fields, vals);
}

export function useAllowedPages(
  slots: ReturnType<typeof loadSlots>,
  ops: ReturnType<typeof useWorkspaceOperations>,
  pagesVersion: number,
  language: string,
) {
  const { current, operations } = ops;
  return useMemo(() => {
    const allowed = slots.navPages.filter(
      (p) => !p.page.requiresAll?.length || (current && pageAllowed(p, operations)),
    );
    return translateNavPages(allowed);
  }, [slots, pagesVersion, language, operations, current]);
}

function parseNavigationSnapshot(raw: unknown): UiNavigationSnapshot | undefined {
  const value = record(raw);
  if (typeof value?.workspaceId !== "string" || typeof value.principalId !== "string") return undefined;
  try {
    const navigation = value.navigation === null ? null : parseNavigation(value.navigation);
    return { workspaceId: value.workspaceId, principalId: value.principalId, navigation };
  } catch {
    return undefined;
  }
}

export function useWorkspaceNavigation(
  ops: ReturnType<typeof useWorkspaceOperations>,
): UiNavigationSnapshot | undefined {
  const { current, operations, signal } = ops;
  const [result, setResult] = useState<{ signal: AbortSignal; navigation?: UiNavigationSnapshot }>();
  useEffect(() => {
    if (!current || !operations.some(({ name }) => name === "workspace.navigation")) return;
    let active = true;
    void invoke("workspace.navigation", {}, signal)
      .then(parseNavigationSnapshot, () => undefined)
      .then((navigation) => {
        if (active && !signal.aborted) setResult({ signal, ...(navigation ? { navigation } : {}) });
      });
    return () => {
      active = false;
    };
  }, [current, operations, signal]);
  return current && result?.signal === signal ? result.navigation : undefined;
}
