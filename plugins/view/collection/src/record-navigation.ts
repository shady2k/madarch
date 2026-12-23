import { useEffect, type MouseEvent } from "react";
import { record, type UiComponentContext } from "@madarch/contract-ui";
import { updateParams, urlParams } from "./projection-state.ts";

type ScrollController = UiComponentContext["scroll"];

export function useCollectionScroll(rows: readonly Record<string, unknown>[] | null, scroll: ScrollController): void {
  useEffect(() => {
    const params = urlParams();
    const saved = params.get("scroll");
    const top = saved === null ? record(history.state)?.collectionScroll : Number(saved);
    if (rows === null || typeof top !== "number" || !Number.isFinite(top)) return;
    scroll?.to(top);
    history.replaceState({ ...record(history.state), collectionScroll: undefined }, "");
    if (saved !== null) {
      params.delete("scroll");
      updateParams(params);
    }
  }, [rows, scroll]);
}

export function recordHref(href: string, scroll?: ScrollController): string {
  const top = scroll?.top() ?? 0;
  history.replaceState({ ...history.state, collectionScroll: top }, "");
  const [path = "", search] = location.hash.split("?");
  const params = new URLSearchParams(search);
  params.set("scroll", String(top));
  return `${href}?${new URLSearchParams({ return: `${path}?${params}` })}`;
}

function clickedCollectionLink(root: HTMLDivElement, target: EventTarget | null): HTMLAnchorElement | null {
  if (!(target instanceof Node) || !root.contains(target)) return null;
  for (let node: Node | null = target; node && node !== root; node = node.parentNode) {
    if (node instanceof HTMLAnchorElement) return node;
  }
  return null;
}

const isRecordHref = (href: string | null | undefined): href is string =>
  Boolean(href && (href.startsWith("#object/") || href.startsWith("#collection/")));

export function followRecord(event: MouseEvent<HTMLDivElement>, scroll?: ScrollController): void {
  if (event.defaultPrevented || event.button || hasModifier(event)) return;
  const href = clickedCollectionLink(event.currentTarget, event.target)?.getAttribute("href");
  if (!isRecordHref(href)) return;
  event.preventDefault();
  location.hash = recordHref(href, scroll);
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
