import { useCallback, useEffect, useMemo, useRef } from "react";
import { parseTarget, targetHref, type UiComponentContext, type UiTarget } from "@madarch/contract-ui";
import type { useWorkspaceOperations } from "./workspace-operations.ts";

export interface HashState {
  readonly rawHash: string;
  readonly route: readonly string[];
  readonly target?: UiTarget;
  readonly malformed: boolean;
}

function hasInvalidViewParam(query: string | undefined): boolean {
  if (!query) return false;
  for (const part of query.split("&")) {
    const [k = "", v] = part.split("=", 2);
    if (k !== "view") continue;
    if (!v) return true;
    try {
      if (!decodeURIComponent(v).trim()) return true;
    } catch {
      return true;
    }
  }
  return false;
}

function decodePathSegments(pathPart: string): readonly string[] | undefined {
  const parts: string[] = [];
  for (const seg of pathPart.split("/")) {
    try {
      parts.push(decodeURIComponent(seg));
    } catch {
      return undefined;
    }
  }
  return parts;
}

function parseTargetOrMalformed(rawHash: string, parts: readonly string[]): HashState {
  const target = parseTarget(rawHash);
  return target ? { rawHash, route: parts, target, malformed: false } : { rawHash, route: [], malformed: true };
}

export function parseWorkspaceHash(rawHash: string): HashState {
  const clean = rawHash.startsWith("#") ? rawHash.slice(1) : rawHash;
  const qIdx = clean.indexOf("?");
  const [pathPart, queryPart] = qIdx >= 0 ? [clean.slice(0, qIdx), clean.slice(qIdx + 1)] : [clean, undefined];
  if (!pathPart) return { rawHash, route: [""], malformed: hasInvalidViewParam(queryPart) };
  const parts = decodePathSegments(pathPart);
  if (!parts) return { rawHash, route: [], malformed: true };
  if (parts[0] === "page" || parts[0] === "object") return parseTargetOrMalformed(rawHash, parts);
  return hasInvalidViewParam(queryPart)
    ? { rawHash, route: [], malformed: true }
    : { rawHash, route: parts, malformed: false };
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
  if (!ops.loaded || routeParts.length !== 3 || routeParts[0] !== "collection") return undefined;
  const [, opName, id] = routeParts;
  if (!opName || !id) return undefined;
  const entityKind = singleEntityKind(ops.operations, opName);
  return entityKind ? { kind: "object", ref: { entityKind, id } } : undefined;
}

export function useLegacyObjectNormalize(
  routeParts: readonly string[],
  ops: ReturnType<typeof useWorkspaceOperations>,
  syncHash: () => void,
  enabled = true,
): UiTarget | undefined {
  const normalized = useMemo(
    () => (enabled ? legacyObjectTarget(routeParts, ops) : undefined),
    [enabled, ops, routeParts],
  );
  useEffect(() => {
    if (!normalized || typeof window === "undefined") return;
    const nextHash = targetHref(normalized);
    if (location.hash !== nextHash) {
      window.history.replaceState(null, "", nextHash);
      syncHash();
    }
  }, [normalized, syncHash]);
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

export function useTabScrollSync(
  tabId: string,
  scroll: NonNullable<ReturnType<typeof useShellScroll>["scroll"]>,
  savedTop: number | undefined,
  setTabStateFor: (key: string, patch: { readonly scrollTop: number }) => void,
) {
  const prevTab = useRef(tabId);
  useEffect(() => {
    if (prevTab.current !== tabId) {
      setTabStateFor(prevTab.current, { scrollTop: scroll.top() });
      prevTab.current = tabId;
    }
    const target = savedTop ?? 0;
    scroll.to(target);
    const frame =
      typeof requestAnimationFrame === "function"
        ? requestAnimationFrame(() => {
            scroll.to(target);
          })
        : 0;
    return () => {
      if (frame && typeof cancelAnimationFrame === "function") cancelAnimationFrame(frame);
    };
  }, [tabId, savedTop, scroll, setTabStateFor]);
}
