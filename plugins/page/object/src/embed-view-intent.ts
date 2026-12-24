import {
  targetHref,
  type ObjectRef,
  type UiComponentContext,
  type UiIntent,
  type ViewSpec,
} from "@madarch/contract-ui";
import type { useEmbedData } from "./embed-view-data.ts";

interface IntentCtx {
  readonly context: UiComponentContext;
  readonly source: ObjectRef;
  readonly saveOpName?: string;
  readonly embed: ReturnType<typeof useEmbedData>;
  readonly aboutHref?: string | undefined;
}

function selectView(ref: ObjectRef, p: IntentCtx): void {
  const found = p.embed.views.find((v) => v.ref.id === ref.id);
  p.embed.patch({ active: ref, settings: found?.settings ?? {}, offset: 0 });
}

function saveAs(title: string, settings: ViewSpec, p: IntentCtx): void {
  if (!p.saveOpName) return;
  void p.context.invoke(p.saveOpName, { source: p.source, title, settings }, p.context.signal).then(p.embed.reload);
}

function openAbout(p: IntentCtx): void {
  if (!p.aboutHref || typeof window === "undefined") return;
  window.location.hash = p.aboutHref;
}

function handleViewIntent(event: UiIntent, p: IntentCtx): void {
  if (event.kind === "select-view") selectView(event.ref, p);
  else if (event.kind === "save-as") saveAs(event.title, event.settings, p);
  else if (event.kind === "about") openAbout(p);
}

function openRow(ref: ObjectRef): void {
  if (typeof window === "undefined") return;
  const href = targetHref({ kind: "object", ref });
  const previous = window.location.hash;
  window.location.hash = previous ? `${href}?${new URLSearchParams({ return: previous })}` : href;
}

export function dispatchIntent(p: IntentCtx, event: UiIntent): void {
  if (event.kind === "open") {
    p.embed.rememberPosition();
    openRow(event.ref);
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
