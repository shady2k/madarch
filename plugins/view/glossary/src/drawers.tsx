import type { ReactElement } from "react";
import type { UiComponentContext } from "@madarch/contract-ui";
import { CreateTermDrawer } from "./create-drawer.tsx";
import { TermDetailDrawer } from "./detail-drawer.tsx";
import type { GlossaryTerm } from "./model.ts";

export function GlossaryDrawers(p: {
  readonly context: UiComponentContext;
  readonly terms: readonly GlossaryTerm[] | null | undefined;
  readonly history: readonly GlossaryTerm[];
  readonly setHistory: (fn: (prev: readonly GlossaryTerm[]) => readonly GlossaryTerm[]) => void;
  readonly creating: boolean;
  readonly setCreating: (next: boolean) => void;
  readonly onCreated: () => void;
}): ReactElement {
  return (
    <>
      <TermDetailDrawer
        context={p.context}
        term={p.history.at(-1)}
        terms={p.terms ?? []}
        canBack={p.history.length > 1}
        onBack={() => {
          p.setHistory((prev) => prev.slice(0, -1));
        }}
        onJump={(term) => {
          p.setHistory((prev) => [...prev, term]);
        }}
        onClose={() => {
          p.setHistory(() => []);
        }}
      />
      <CreateTermDrawer
        context={p.context}
        open={p.creating}
        onClose={() => {
          p.setCreating(false);
        }}
        onCreated={p.onCreated}
      />
    </>
  );
}
