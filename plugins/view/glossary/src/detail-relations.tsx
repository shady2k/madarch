import { useEffect, useState, type ReactElement } from "react";
import type { UiButtonProps, UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { loadTermRelations, type GlossaryBindings, type GlossaryRelation, type GlossaryTerm } from "./model.ts";

type Loaded = { readonly termId: string; readonly rows: readonly GlossaryRelation[] };
type Jump = (term: GlossaryTerm) => void;

export function useTermRelations(context: UiComponentContext, termId: string, bindings?: GlossaryBindings) {
  const [state, setState] = useState<Loaded | null>(null);
  useEffect(() => {
    if (!termId) return;
    let active = true;
    void loadTermRelations(context, termId, bindings).then((rows) => {
      if (active && !context.signal.aborted) setState({ termId, rows });
    });
    return () => {
      active = false;
    };
  }, [context, termId, bindings]);
  const ready = Boolean(termId) && state?.termId === termId;
  return { loading: Boolean(termId) && !ready, rows: ready ? state.rows : [] };
}

function RelationRow(p: {
  readonly context: UiComponentContext;
  readonly rel: GlossaryRelation;
  readonly match: GlossaryTerm | undefined;
  readonly onJump: Jump;
}): ReactElement {
  const Button = p.context.component<UiButtonProps>("ui.button");
  const dirLabel = p.rel.direction === "out" ? t("outgoing") : t("incoming");
  const jump = () => {
    if (p.match) p.onJump(p.match);
  };
  const body = p.match ? (
    <Button variant="link" size="content" className="justify-start text-left" onClick={jump}>
      {p.match.title}
    </Button>
  ) : (
    <span className="min-w-0 break-words text-[var(--fs-small)] text-ink [font-family:var(--font-mono)]">
      {p.rel.label}
    </span>
  );
  return (
    <div className="grid grid-cols-[minmax(96px,32%)_minmax(0,1fr)] items-center gap-2 border-b border-[var(--border-subtle)] py-2">
      <span className="text-[var(--fs-small)] text-secondary">{`${dirLabel} · ${p.rel.relationType}`}</span>
      {body}
    </div>
  );
}

export function DrawerRelations(p: {
  readonly context: UiComponentContext;
  readonly loading: boolean;
  readonly relations: readonly GlossaryRelation[];
  readonly terms: readonly GlossaryTerm[];
  readonly onJump: Jump;
}): ReactElement {
  const Skeleton = p.context.component("ui.skeleton");
  const heading = p.loading ? t("relations") : `${t("relations")} · ${String(p.relations.length)}`;
  const body = p.loading ? (
    <Skeleton label={t("loading-relations")} />
  ) : !p.relations.length ? (
    <p className="m-0 py-2 text-[var(--fs-small)] text-muted">{t("no-relations")}</p>
  ) : (
    p.relations.map((rel) => (
      <RelationRow
        key={rel.id}
        context={p.context}
        rel={rel}
        match={p.terms.find((x) => x.id === rel.targetId)}
        onJump={p.onJump}
      />
    ))
  );
  return (
    <div>
      <h2 className="mb-1 mt-2 text-[var(--fs-h2)] font-semibold text-ink [font-family:var(--font-serif)]">
        {heading}
      </h2>
      {body}
    </div>
  );
}
