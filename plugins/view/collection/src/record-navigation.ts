import { useEffect, type MouseEvent } from "react";
import { record } from "@madarch/contract-ui";
import { updateParams, urlParams } from "./projection-state.ts";

export function useCollectionScroll(rows: readonly Record<string, unknown>[] | null): void {
  useEffect(() => {
    const params = urlParams();
    const saved = params.get("scroll");
    const top = saved === null ? record(history.state)?.collectionScroll : Number(saved);
    if (rows === null || typeof top !== "number" || !Number.isFinite(top)) return;
    document.querySelector(".shell-scroll")?.scrollTo({ top });
    history.replaceState({ ...record(history.state), collectionScroll: undefined }, "");
    if (saved !== null) {
      params.delete("scroll");
      updateParams(params);
    }
  }, [rows]);
}

export function recordHref(href: string): string {
  const scroll = document.querySelector(".shell-scroll")?.scrollTop ?? 0;
  history.replaceState({ ...history.state, collectionScroll: scroll }, "");
  const [path = "", search] = location.hash.split("?");
  const params = new URLSearchParams(search);
  params.set("scroll", String(scroll));
  return `${href}?${new URLSearchParams({ return: `${path}?${params}` })}`;
}

function clickedCollectionLink(root: HTMLDivElement, target: EventTarget | null): HTMLAnchorElement | null {
  if (!(target instanceof Node) || !root.contains(target)) return null;
  for (let node: Node | null = target; node && node !== root; node = node.parentNode) {
    if (node instanceof HTMLAnchorElement) return node;
  }
  return null;
}

export function followRecord(event: MouseEvent<HTMLDivElement>): void {
  if (event.defaultPrevented || event.button || hasModifier(event)) return;
  const link = clickedCollectionLink(event.currentTarget, event.target);
  const href = link?.getAttribute("href");
  if (!href?.startsWith("#collection/")) return;
  event.preventDefault();
  location.hash = recordHref(href);
}

function hasModifier(event: MouseEvent): boolean {
  return event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
}

function writeTab(tab: string): void {
  const params = urlParams();
  if (tab === "about") params.set("tab", tab);
  else params.delete("tab");
  updateParams(params);
}

export function selectCollectionTab(setActiveTab: (tab: string) => void) {
  return (tab: string) => {
    writeTab(tab);
    setActiveTab(tab);
  };
}
