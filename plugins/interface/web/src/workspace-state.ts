import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { parseTarget, targetHref, type UiComponentContext, type UiTabState, type UiTarget } from "@madarch/contract-ui";
import { pageAllowed } from "./slot-routes.ts";
import type { loadSlots } from "./slots.ts";
import { translateNavPages } from "./translate-operations.ts";
import type { useWorkspaceOperations } from "./workspace-operations.ts";

const RESERVED_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const EMPTY_TITLES: Readonly<Record<string, string>> = {};
const EMPTY_TAB_STATES: Readonly<Record<string, UiTabState>> = {};

interface ScopedMap<T> {
  readonly scope: number;
  readonly map: Readonly<Record<string, T>>;
}

function safeRouteParts(hash: string): { readonly parts: readonly string[]; readonly malformed: boolean } {
  const [path = ""] = hash.slice(1).split("?", 1);
  if (!path) return { parts: [""], malformed: false };
  const raw = path.split("/");
  const parts: string[] = [];
  for (const seg of raw) {
    try {
      parts.push(decodeURIComponent(seg));
    } catch {
      return { parts: [], malformed: true };
    }
  }
  return { parts, malformed: false };
}

interface HashState {
  readonly rawHash: string;
  readonly route: readonly string[];
  readonly target?: UiTarget;
  readonly malformed: boolean;
}

function readHashState(): HashState {
  const rawHash = location.hash;
  const { parts, malformed } = safeRouteParts(rawHash);
  const target = malformed ? undefined : parseTarget(rawHash);
  return { rawHash, route: parts, ...(target ? { target } : {}), malformed };
}

export function usePageTitles(scope: number, enabled: boolean) {
  const [state, setState] = useState<ScopedMap<string>>({ scope, map: EMPTY_TITLES });
  useEffect(() => {
    setState((prev) => (prev.scope >= scope ? prev : { scope, map: EMPTY_TITLES }));
  }, [scope]);
  const setPageTitle = useCallback(
    (routeKey: string, title: string) => {
      if (!enabled) return;
      const trimmed = title.trim();
      if (!routeKey || RESERVED_KEYS.has(routeKey) || !trimmed) return;
      setState((prev) => {
        if (prev.scope > scope) return prev;
        const base = prev.scope === scope ? prev.map : EMPTY_TITLES;
        if (Object.hasOwn(base, routeKey) && base[routeKey] === trimmed) return prev;
        return { scope, map: { ...base, [routeKey]: trimmed } };
      });
    },
    [scope, enabled],
  );
  const clearPageTitle = useCallback(
    (routeKey: string) => {
      if (!routeKey || RESERVED_KEYS.has(routeKey)) return;
      setState((prev) => {
        if (prev.scope !== scope || !Object.hasOwn(prev.map, routeKey)) return prev;
        const next = Object.fromEntries(Object.entries(prev.map).filter(([k]) => k !== routeKey));
        return { scope, map: next };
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
  const setTabState = useCallback(
    (patch: Partial<UiTabState>) => {
      if (!enabled || !activeKey || RESERVED_KEYS.has(activeKey)) return;
      setState((prev) => {
        if (prev.scope > scope) return prev;
        const base = prev.scope === scope ? prev.map : EMPTY_TAB_STATES;
        const current = base[activeKey] ?? {};
        return { scope, map: { ...base, [activeKey]: { ...current, ...patch } } };
      });
    },
    [scope, enabled, activeKey],
  );
  const tabState = enabled && activeKey && state.scope === scope ? state.map[activeKey] : undefined;
  return { tabState, setTabState };
}

export function useHashState(): HashState {
  const [hashState, setHashState] = useState<HashState>(() => readHashState());
  useEffect(() => {
    const onHash = () => {
      setHashState(readHashState());
    };
    window.addEventListener("hashchange", onHash);
    window.addEventListener("popstate", onHash);
    return () => {
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener("popstate", onHash);
    };
  }, []);
  return hashState;
}

function singleEntityKind(
  ops: ReturnType<typeof useWorkspaceOperations>["operations"],
  opName: string,
): string | undefined {
  const matches = ops.filter((op) => op.name === opName && Boolean(op.entityKind));
  return matches.length === 1 ? matches[0]?.entityKind : undefined;
}

function legacyObjectTarget(
  routeParts: readonly string[],
  ops: ReturnType<typeof useWorkspaceOperations>,
): UiTarget | undefined {
  const [head, opName, id] = routeParts;
  if (!ops.loaded || head !== "collection" || routeParts.length !== 3 || !opName || !id) return undefined;
  const entityKind = singleEntityKind(ops.operations, opName);
  return entityKind ? { kind: "object", ref: { entityKind, id } } : undefined;
}

export function useLegacyObjectNormalize(
  routeParts: readonly string[],
  ops: ReturnType<typeof useWorkspaceOperations>,
): UiTarget | undefined {
  const normalized = useMemo(() => legacyObjectTarget(routeParts, ops), [ops, routeParts]);
  useEffect(() => {
    if (!normalized || typeof window === "undefined") return;
    const nextHash = targetHref(normalized);
    if (location.hash !== nextHash) window.history.replaceState(null, "", nextHash);
  }, [normalized]);
  return normalized;
}

export function useShellScroll() {
  const target = useRef<UiComponentContext["scroll"]>(undefined);
  const onScrollContainer = useCallback((ctrl: UiComponentContext["scroll"]) => {
    target.current = ctrl;
  }, []);
  const scroll = useMemo<NonNullable<UiComponentContext["scroll"]>>(
    () => ({
      top: () => target.current?.top() ?? 0,
      to: (top: number) => {
        target.current?.to(top);
      },
    }),
    [],
  );
  return { scroll, onScrollContainer };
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
