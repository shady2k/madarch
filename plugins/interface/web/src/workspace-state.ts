import { useCallback, useEffect, useMemo, useState } from "react";
import { route } from "@madarch/contract-ui";
import { pageAllowed } from "./slot-routes.ts";
import type { loadSlots } from "./slots.ts";
import { translateNavPages } from "./translate-operations.ts";
import type { useWorkspaceOperations } from "./workspace-operations.ts";

const RESERVED_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const EMPTY_TITLES: Readonly<Record<string, string>> = {};

interface ScopedTitles {
  readonly scope: number;
  readonly titles: Readonly<Record<string, string>>;
}

function nextScopedTitles(prev: ScopedTitles, scope: number, routeKey: string, title: string): ScopedTitles {
  if (prev.scope > scope) return prev;
  const base = prev.scope === scope ? prev.titles : EMPTY_TITLES;
  if (Object.hasOwn(base, routeKey) && base[routeKey] === title) {
    return prev.scope === scope ? prev : { scope, titles: base };
  }
  return { scope, titles: { ...base, [routeKey]: title } };
}

export function usePageTitles(scope: number, enabled: boolean) {
  const [state, setState] = useState<ScopedTitles>({ scope, titles: EMPTY_TITLES });
  useEffect(() => {
    setState((prev) => (prev.scope >= scope ? prev : { scope, titles: EMPTY_TITLES }));
  }, [scope]);
  const setPageTitle = useCallback(
    (routeKey: string, title: string) => {
      if (!enabled) return;
      const trimmed = title.trim();
      if (!routeKey || RESERVED_KEYS.has(routeKey) || !trimmed) return;
      setState((prev) => nextScopedTitles(prev, scope, routeKey, trimmed));
    },
    [scope, enabled],
  );
  const pageTitles = enabled && state.scope === scope ? state.titles : EMPTY_TITLES;
  return { pageTitles, setPageTitle };
}

export function useHashRoute(): readonly string[] {
  const [currentRoute, setCurrentRoute] = useState<readonly string[]>(() => route());
  useEffect(() => {
    const onHash = () => {
      setCurrentRoute(route());
    };
    window.addEventListener("hashchange", onHash);
    return () => {
      window.removeEventListener("hashchange", onHash);
    };
  }, []);
  return currentRoute;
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
