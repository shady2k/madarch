import { targetHref, type ObjectRef, type UiComponentContext, type UiIntent } from "@madarch/contract-ui";
import type { useEmbedData } from "./embed-view-data.ts";

export interface IntentCtx {
  readonly context: UiComponentContext;
  readonly source: ObjectRef;
  readonly saveOpName?: string;
  readonly state: ReturnType<typeof useEmbedData>;
  readonly toggleAbout: () => void;
}

function handleViewIntent(event: UiIntent, p: IntentCtx): void {
  if (event.kind === "select-view") {
    const found = p.state.views.find((v) => v.ref.id === event.ref.id);
    p.state.patch({ active: event.ref, settings: found?.settings ?? {}, offset: 0 });
  } else if (event.kind === "save-as" && p.saveOpName) {
    void p.context
      .invoke(p.saveOpName, { source: p.source, title: event.title, settings: event.settings }, p.context.signal)
      .then(p.state.reload);
  } else if (event.kind === "about") {
    p.toggleAbout();
  }
}

export function dispatchIntent(event: UiIntent, p: IntentCtx): void {
  if (event.kind === "open" && typeof window !== "undefined") {
    window.location.hash = targetHref({ kind: "object", ref: event.ref });
    return;
  }
  if (event.kind === "search") {
    p.state.patch({ search: event.text, offset: 0 });
    return;
  }
  if (event.kind === "page") {
    p.state.patch({ offset: event.offset });
    return;
  }
  if (event.kind === "preview") {
    p.state.patch({ settings: event.settings, offset: 0 });
    return;
  }
  handleViewIntent(event, p);
}
