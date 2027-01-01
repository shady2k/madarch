import { t } from "./messages.ts";
import { Fragment, useState, type ReactElement } from "react";
import type { UiButtonProps, UiComponentContext, UiReactComponentProps } from "@madarch/contract-ui";
import {
  extractProvenance,
  extractProvenanceParts,
  formatVerifiedAt,
  lookupGlossaryTerm,
  shortCommit,
  type ProvenancePart,
} from "./provenance.ts";

function useGlossaryState(ctx: UiComponentContext, term: string, initialDef?: string) {
  const [open, setOpen] = useState(false);
  const [definition, setDefinition] = useState(initialDef);
  const [loaded, setLoaded] = useState(Boolean(initialDef));
  const glossaryOp = typeof ctx.props?.glossaryOperation === "string" ? ctx.props.glossaryOperation : undefined;

  const show = (next: boolean) => {
    setOpen(next);
    if (!next || loaded || !glossaryOp) return;
    setLoaded(true);
    void lookupGlossaryTerm(ctx, term, glossaryOp).then((def) => {
      setDefinition(def);
    });
  };
  return { open, definition: definition || t("unknown-value"), show };
}

function makeGlossaryHandlers(open: boolean, show: (next: boolean) => void) {
  return {
    onClick: () => {
      show(!open);
    },
    onMouseEnter: () => {
      show(true);
    },
    onMouseLeave: () => {
      show(false);
    },
    onFocus: () => {
      show(true);
    },
    onBlur: () => {
      show(false);
    },
    onKeyDown: (event: { readonly key: string }) => {
      if (event.key === "Escape") show(false);
    },
  };
}

function GlossaryControl({
  ctx,
  term,
  initialDef,
}: {
  ctx: UiComponentContext;
  term: string;
  initialDef?: string;
}): ReactElement {
  const tipId = `glossary-tip-${ctx.instanceId}`;
  const { open, definition, show } = useGlossaryState(ctx, term, initialDef);
  const Button = ctx.component<UiButtonProps>("ui.button");
  return (
    <span className="relative inline-flex items-center gap-1">
      <Button
        type="button"
        variant="link"
        size="content"
        className="ui-glossary-term"
        aria-describedby={tipId}
        aria-expanded={open ? "true" : "false"}
        title={definition}
        {...makeGlossaryHandlers(open, show)}
      >
        {term}
      </Button>
      <span
        id={tipId}
        role="tooltip"
        hidden={!open}
        className="ui-glossary-tooltip rounded-[var(--radius-row)] border border-line bg-page px-2 py-1 text-small text-ink shadow-[var(--shadow-low)]"
      >
        {definition}
      </span>
    </span>
  );
}

function provenanceLabel(value: string): string {
  return value || t("unknown-value");
}

function provenanceParts(
  info: ReturnType<typeof extractProvenance>,
  props: UiComponentContext["props"],
): readonly ProvenancePart[] {
  return [
    {
      label: `${t("source")} ${provenanceLabel(info.source)}`,
      hint: provenanceLabel(info.source),
      ...(typeof props?.sourceHref === "string" ? { href: props.sourceHref } : {}),
    },
    {
      label: `${t("commit")} ${provenanceLabel(shortCommit(info.commit))}`,
      hint: provenanceLabel(info.commit),
      ...(typeof props?.commitHref === "string" ? { href: props.commitHref } : {}),
    },
    {
      label: `${t("verified")} ${provenanceLabel(formatVerifiedAt(info.verifiedAt))}`,
      hint: provenanceLabel(info.verifiedAt),
    },
  ];
}

function renderPart(context: UiComponentContext, part: ProvenancePart): ReactElement {
  const title = part.hint ?? part.label;
  if (part.href !== undefined) {
    const Link = context.component<UiButtonProps>("ui.button");
    return (
      <Link
        href={part.href}
        variant="link"
        size="content"
        className="min-w-0 truncate rounded-[var(--radius-row)] focus-visible:outline-2"
        title={title}
      >
        {part.label}
      </Link>
    );
  }
  return (
    <span className="min-w-0 truncate" title={title}>
      {part.label}
    </span>
  );
}

export default function ProvenanceBadgeComponent({ context }: UiReactComponentProps): ReactElement {
  const info = extractProvenance(context);
  const parts = extractProvenanceParts(context) ?? provenanceParts(info, context.props);
  return (
    <span
      data-testid="provenance-chip"
      className="ui-provenance-badge provenance-line inline-flex min-w-0 max-w-full flex-wrap items-baseline gap-x-1 text-meta text-muted"
      data-freshness={info.freshness}
      data-commit={info.commit}
      data-verified-at={info.verifiedAt}
    >
      {parts.map((part, index) => (
        <Fragment key={index}>
          {index === 0 ? null : <span aria-hidden="true">·</span>}
          {renderPart(context, part)}
        </Fragment>
      ))}
      {info.term ? (
        <GlossaryControl
          ctx={context}
          term={info.term}
          {...(info.definition !== undefined ? { initialDef: info.definition } : {})}
        />
      ) : null}
    </span>
  );
}
