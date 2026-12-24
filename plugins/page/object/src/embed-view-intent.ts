import { targetHref, type ObjectRef, type UiComponentContext, type UiIntent } from "@madarch/contract-ui";
import type { useEmbedData } from "./embed-view-data.ts";

interface IntentCtx {
  readonly context: UiComponentContext;
  readonly source: ObjectRef;
  readonly saveOpName?: string;
  readonly embed: ReturnType<typeof useEmbedData>;
  readonly toggleAbout: () => void;
}

function handleViewIntent(event: UiIntent, p: IntentCtx): void {
  if (event.kind === "select-view") {
    const found = p.embed.views.find((v) => v.ref.id === event.ref.id);
    p.embed.patch({ active: event.ref, settings: found?.settings ?? {}, offset: 0 });
  } else if (event.kind === "save-as" && p.saveOpName) {
    void p.context
      .invoke(p.saveOpName, { source: p.source, title: event.title, settings: event.settings }, p.context.signal)
      .then(p.embed.reload);
  } else if (event.kind === "about") {
    p.toggleAbout();
  }
}

function openRow(ref: ObjectRef, context: UiComponentContext): void {
  if (typeof window === "undefined") return;
  if (context.scroll) context.setTabState?.({ scrollTop: context.scroll.top() });
  const href = targetHref({ kind: "object", ref });
  const previous = window.location.hash;
  window.location.hash = previous ? `${href}?${new URLSearchParams({ return: previous })}` : href;
}

export function dispatchIntent(event: UiIntent, p: IntentCtx): void {
  if (event.kind === "open") {
    openRow(event.ref, p.context);
    return;
  }
  if (event.kind === "search") {
    p.embed.patch({ search: event.text, offset: 0 });
    return;
  }
  if (event.kind === "page") {
    p.embed.patch({ offset: event.offset });
    return;
  }
  if (event.kind === "preview") {
    p.embed.patch({ settings: event.settings, offset: 0 });
    return;
  }
  handleViewIntent(event, p);
}
