import { useEffect, useState, type ReactElement } from "react";
import {
  hashHref,
  type UiBadgeProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiSheetProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { loadTermRelations, statusLabel, type GlossaryRelation, type GlossaryTerm } from "./model.ts";

function PropRow({ label, value }: { readonly label: string; readonly value: string }): ReactElement {
  return (
    <div className="grid grid-cols-[minmax(96px,32%)_minmax(0,1fr)] gap-2 border-b border-[var(--border-subtle)] py-2">
      <span className="text-[var(--fs-small)] text-secondary">{label}</span>
      <span className="min-w-0 break-words text-[var(--fs-body)] text-ink">{value}</span>
    </div>
  );
}

function RelationRow({
  context,
  rel,
  match,
  onJump,
}: {
  readonly context: UiComponentContext;
  readonly rel: GlossaryRelation;
  readonly match: GlossaryTerm | undefined;
  readonly onJump: (term: GlossaryTerm) => void;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const dirLabel = rel.direction === "out" ? t("outgoing") : t("incoming");
  return (
    <div className="grid grid-cols-[minmax(96px,32%)_minmax(0,1fr)] items-center gap-2 border-b border-[var(--border-subtle)] py-2">
      <span className="text-[var(--fs-small)] text-secondary">{`${dirLabel} · ${rel.relationType}`}</span>
      {match ? (
        <Button
          variant="link"
          size="content"
          className="justify-start text-left"
          onClick={() => {
            onJump(match);
          }}
        >
          {match.name}
        </Button>
      ) : (
        <span className="min-w-0 break-words text-[var(--fs-small)] text-ink [font-family:var(--font-mono)]">
          {rel.label}
        </span>
      )}
    </div>
  );
}

function TermProps({ term }: { readonly term: GlossaryTerm }): ReactElement {
  return (
    <div>
      <h2 className="mb-1 mt-1 text-[var(--fs-h2)] font-semibold text-ink [font-family:var(--font-serif)]">
        {t("properties")}
      </h2>
      <PropRow label={t("identifier")} value={term.identifier} />
      <PropRow label={t("definition")} value={term.definition || "—"} />
      {term.synonyms.length ? <PropRow label={t("synonyms")} value={term.synonyms.join(" · ")} /> : null}
      {term.context ? <PropRow label={t("context")} value={term.context} /> : null}
      {term.ambiguous ? <PropRow label={t("ambiguous")} value={term.ambiguous} /> : null}
    </div>
  );
}

function useRelations(context: UiComponentContext, termId: string) {
  const [relations, setRelations] = useState<readonly GlossaryRelation[]>([]);
  useEffect(() => {
    if (!termId) return;
    let active = true;
    void loadTermRelations(context, termId).then((rows) => {
      if (active && !context.signal.aborted) setRelations(rows);
    });
    return () => {
      active = false;
    };
  }, [context, termId]);
  return relations;
}

const RECORD_LINK =
  "mt-2 inline-flex h-[var(--control-compact)] w-fit items-center rounded-[var(--radius-control)] border border-[var(--border-strong)] px-2.5 text-[var(--fs-small)] text-ink no-underline hover:bg-[var(--surface-hover)]";

function DrawerHeader(p: {
  readonly context: UiComponentContext;
  readonly term: GlossaryTerm;
  readonly canBack: boolean;
  readonly onBack: () => void;
}): ReactElement {
  const Badge = p.context.component<UiBadgeProps>("ui.badge");
  const Button = p.context.component<UiButtonProps>("ui.button");
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      {p.canBack ? (
        <Button variant="ghost" size="sm" onClick={p.onBack}>
          {t("back")}
        </Button>
      ) : (
        <span className="text-[var(--fs-code)] text-secondary [font-family:var(--font-mono)]">{p.term.identifier}</span>
      )}
      <Badge variant={p.term.status === "deprecated" ? "outline" : "proc"}>{statusLabel(p.term.status)}</Badge>
    </div>
  );
}

function DrawerRelations(p: {
  readonly context: UiComponentContext;
  readonly relations: readonly GlossaryRelation[];
  readonly terms: readonly GlossaryTerm[];
  readonly onJump: (term: GlossaryTerm) => void;
}): ReactElement {
  return (
    <div>
      <h2 className="mb-1 mt-2 text-[var(--fs-h2)] font-semibold text-ink [font-family:var(--font-serif)]">
        {`${t("relations")} · ${String(p.relations.length)}`}
      </h2>
      {!p.relations.length ? <p className="m-0 py-2 text-[var(--fs-small)] text-muted">{t("no-relations")}</p> : null}
      {p.relations.map((rel) => (
        <RelationRow
          key={rel.id}
          context={p.context}
          rel={rel}
          match={p.terms.find((x) => x.id === rel.targetId)}
          onJump={p.onJump}
        />
      ))}
    </div>
  );
}

export function TermDetailDrawer(p: {
  readonly context: UiComponentContext;
  readonly term: GlossaryTerm | undefined;
  readonly terms: readonly GlossaryTerm[];
  readonly canBack: boolean;
  readonly onBack: () => void;
  readonly onJump: (term: GlossaryTerm) => void;
  readonly onClose: () => void;
}): ReactElement | null {
  const Sheet = p.context.component<UiSheetProps>("ui.sheet");
  const relations = useRelations(p.context, p.term?.id ?? "");
  if (!p.term) return null;
  const term = p.term;
  const onOpenChange = (open: boolean) => {
    if (!open) p.onClose();
  };
  return (
    <Sheet
      open
      side="right"
      title={term.name}
      closeLabel={t("close")}
      className="w-[min(460px,_94vw)]"
      onOpenChange={onOpenChange}
    >
      <div className="flex flex-col gap-3">
        <DrawerHeader context={p.context} term={term} canBack={p.canBack} onBack={p.onBack} />
        <TermProps term={term} />
        <DrawerRelations context={p.context} relations={relations} terms={p.terms} onJump={p.onJump} />
        <a href={hashHref("collection", "glossary-term.list", term.id)} className={RECORD_LINK}>
          {t("open-record")}
        </a>
      </div>
    </Sheet>
  );
}
