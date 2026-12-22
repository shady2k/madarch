import type { ReactElement } from "react";
import {
  hashHref,
  type UiBadgeProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiSheetProps,
} from "@madarch/contract-ui";
import { CreateTermDrawer } from "./create-drawer.tsx";
import { DrawerRelations, useTermRelations } from "./detail-relations.tsx";
import { t } from "./messages.ts";
import { statusLabel, type GlossaryTerm } from "./model.ts";

export interface GlossaryUi {
  readonly history: readonly GlossaryTerm[];
  readonly setHistory: (fn: (prev: readonly GlossaryTerm[]) => readonly GlossaryTerm[]) => void;
  readonly creating: boolean;
  readonly setCreating: (next: boolean) => void;
  readonly onCreated: () => void;
}
type Ctx = UiComponentContext;
const propRow = (label: string, value: string): ReactElement => (
  <div className="grid grid-cols-[minmax(96px,32%)_minmax(0,1fr)] gap-2 border-b border-[var(--border-subtle)] py-2">
    <span className="text-[var(--fs-small)] text-secondary">{label}</span>
    <span className="min-w-0 break-words text-[var(--fs-body)] text-ink">{value}</span>
  </div>
);

function TermProps({ term }: { readonly term: GlossaryTerm }): ReactElement {
  return (
    <div>
      <h2 className="mb-1 mt-1 text-[var(--fs-h2)] font-semibold text-ink [font-family:var(--font-serif)]">
        {t("properties")}
      </h2>
      {propRow(t("identifier"), term.identifier)}
      {propRow(t("definition"), term.definition || "—")}
      {term.synonyms.length ? propRow(t("synonyms"), term.synonyms.join(" · ")) : null}
      {term.context ? propRow(t("context"), term.context) : null}
      {term.ambiguous ? propRow(t("ambiguous"), term.ambiguous) : null}
    </div>
  );
}

type HeadProps = { context: Ctx; term: GlossaryTerm; canBack: boolean; onBack: () => void };
function DrawerHead({ context, term, canBack, onBack }: HeadProps): ReactElement {
  const [Badge, Button] = [context.component<UiBadgeProps>("ui.badge"), context.component<UiButtonProps>("ui.button")];
  const left = canBack ? (
    <Button variant="ghost" size="sm" onClick={onBack}>
      {t("back")}
    </Button>
  ) : (
    <span className="text-[var(--fs-code)] text-secondary [font-family:var(--font-mono)]">{term.identifier}</span>
  );
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      {left}
      <Badge variant={term.status === "deprecated" ? "outline" : "proc"}>{statusLabel(term.status)}</Badge>
    </div>
  );
}

const historyOps = (ui: GlossaryUi) => ({
  back: () => {
    ui.setHistory((prev) => prev.slice(0, -1));
  },
  jump: (next: GlossaryTerm) => {
    ui.setHistory((prev) => [...prev, next]);
  },
  openChange: (open: boolean) => {
    if (!open) ui.setHistory(() => []);
  },
});

type DetailProps = { context: Ctx; term: GlossaryTerm; terms: readonly GlossaryTerm[]; ui: GlossaryUi };
function TermDetailSheet({ context, term, terms, ui }: DetailProps): ReactElement {
  const [Button, Sheet] = [context.component<UiButtonProps>("ui.button"), context.component<UiSheetProps>("ui.sheet")];
  const rel = useTermRelations(context, term.id);
  const ops = historyOps(ui);
  const href = hashHref("collection", "glossary-term.list", term.id);
  const sheet = {
    open: true,
    side: "right" as const,
    title: term.name,
    closeLabel: t("close"),
    onOpenChange: ops.openChange,
  };
  return (
    <Sheet {...sheet} className="w-[min(460px,_94vw)]">
      <div className="flex flex-col gap-3">
        <DrawerHead context={context} term={term} canBack={ui.history.length > 1} onBack={ops.back} />
        <TermProps term={term} />
        <DrawerRelations context={context} loading={rel.loading} relations={rel.rows} terms={terms} onJump={ops.jump} />
        <Button href={href} variant="outline" size="sm" fit className="mt-2">
          {t("open-record")}
        </Button>
      </div>
    </Sheet>
  );
}

type DrawersProps = { context: Ctx; terms: readonly GlossaryTerm[]; ui: GlossaryUi };
export function GlossaryDrawers({ context, terms, ui }: DrawersProps): ReactElement {
  const term = ui.history.at(-1);
  const closeCreate = () => {
    ui.setCreating(false);
  };
  return (
    <>
      {term ? <TermDetailSheet key={term.id} context={context} term={term} terms={terms} ui={ui} /> : null}
      <CreateTermDrawer context={context} open={ui.creating} onClose={closeCreate} onCreated={ui.onCreated} />
    </>
  );
}
