import type { ReactElement } from "react";
import { objectHrefForOperation, type UiBadgeProps, type UiButtonProps, type UiSheetProps } from "@madarch/contract-ui";
import { CreateTermDrawer } from "./create-drawer.tsx";
import { DrawerRelations, useTermRelations } from "./detail-relations.tsx";
import { ownerFieldLabel, t } from "./messages.ts";
import { statusLabel, type GlossaryEnv, type GlossaryTerm } from "./model.ts";

export type GlossaryUi = {
  readonly history: readonly GlossaryTerm[];
  readonly setHistory: (fn: (p: readonly GlossaryTerm[]) => readonly GlossaryTerm[]) => void;
  readonly creating: boolean;
  readonly setCreating: (n: boolean) => void;
  readonly onCreated: () => void;
};
const propRow = (key: string, label: string, value: string): ReactElement => (
  <div
    key={key}
    className="grid grid-cols-[minmax(96px,32%)_minmax(0,1fr)] gap-2 border-b border-[var(--border-subtle)] py-2"
  >
    <span className="text-[var(--fs-small)] text-secondary">{label}</span>
    <span className="min-w-0 break-words text-[var(--fs-body)] text-ink">{value}</span>
  </div>
);
const fmt = (v: unknown) =>
  Array.isArray(v)
    ? v.filter((x): x is string => typeof x === "string" && x.trim().length > 0).join(" · ")
    : typeof v === "string"
      ? v.trim()
      : "";

function TermProps(p: { readonly env: GlossaryEnv; readonly term: GlossaryTerm }): ReactElement {
  const { schema, descriptor } = p.env;
  const rows = (schema?.fields ?? [])
    .filter(([n]) => n !== schema?.titleField && n !== schema?.facetField)
    .flatMap(([n]) => {
      const text = fmt(p.term.raw[n]);
      return text || n === schema?.keyField || n === schema?.summaryField
        ? [propRow(n, ownerFieldLabel(n, descriptor), text || "—")]
        : [];
    });
  return (
    <div>
      <h2 className="mb-1 mt-1 text-[var(--fs-h2)] font-semibold text-ink [font-family:var(--font-serif)]">
        {t("properties")}
      </h2>
      {rows}
    </div>
  );
}

function DrawerHead(p: {
  readonly env: GlossaryEnv;
  readonly term: GlossaryTerm;
  readonly canBack: boolean;
  readonly onBack: () => void;
}): ReactElement {
  const [Badge, Button] = [
    p.env.context.component<UiBadgeProps>("ui.badge"),
    p.env.context.component<UiButtonProps>("ui.button"),
  ];
  const left = p.canBack ? (
    <Button variant="ghost" size="sm" onClick={p.onBack}>
      {t("back")}
    </Button>
  ) : (
    <span className="text-[var(--fs-code)] text-secondary [font-family:var(--font-mono)]">{p.term.key}</span>
  );
  const def = p.env.schema?.facetValues[0];
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      {left}
      {p.term.facet ? (
        <Badge variant={def && p.term.facet !== def ? "outline" : "proc"}>
          {statusLabel(p.term.facet, p.env.descriptor)}
        </Badge>
      ) : null}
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

type DetailProps = {
  readonly env: GlossaryEnv;
  readonly term: GlossaryTerm;
  readonly terms: readonly GlossaryTerm[];
  readonly ui: GlossaryUi;
};
function openRecordHref(env: GlossaryEnv, listOp: string, id: string, pageId?: string) {
  const base = objectHrefForOperation(env.context.operations, listOp, id);
  const back = base ? (location.hash.startsWith("#") ? location.hash : pageId ? `#${pageId}` : "") : "";
  return base && back ? `${base}?${new URLSearchParams({ return: back })}` : base;
}

function TermDetailSheet(p: DetailProps): ReactElement {
  const [Button, Sheet] = [
    p.env.context.component<UiButtonProps>("ui.button"),
    p.env.context.component<UiSheetProps>("ui.sheet"),
  ];
  const rel = useTermRelations(p.env.context, p.term.id, p.env.bindings);
  const ops = historyOps(p.ui);
  const listOp = p.env.bindings?.operations?.list;
  const openHref = listOp ? openRecordHref(p.env, listOp, p.term.id, p.env.bindings.pageId) : undefined;
  return (
    <Sheet
      open
      side="right"
      title={p.term.title}
      closeLabel={t("close")}
      onOpenChange={ops.openChange}
      className="w-[min(460px,_94vw)]"
    >
      <div className="flex flex-col gap-3">
        <DrawerHead env={p.env} term={p.term} canBack={p.ui.history.length > 1} onBack={ops.back} />
        <TermProps env={p.env} term={p.term} />
        <DrawerRelations
          context={p.env.context}
          loading={rel.loading}
          relations={rel.rows}
          terms={p.terms}
          onJump={ops.jump}
        />
        {openHref ? (
          <Button href={openHref} variant="outline" size="sm" fit className="mt-2">
            {t("open-record")}
          </Button>
        ) : null}
      </div>
    </Sheet>
  );
}

export function GlossaryDrawers(p: {
  readonly env: GlossaryEnv;
  readonly terms: readonly GlossaryTerm[];
  readonly ui: GlossaryUi;
}): ReactElement {
  const term = p.ui.history.at(-1);
  return (
    <>
      {term ? <TermDetailSheet key={term.id} env={p.env} term={term} terms={p.terms} ui={p.ui} /> : null}
      <CreateTermDrawer
        env={p.env}
        open={p.ui.creating}
        onClose={() => {
          p.ui.setCreating(false);
        }}
        onCreated={p.ui.onCreated}
      />
    </>
  );
}
