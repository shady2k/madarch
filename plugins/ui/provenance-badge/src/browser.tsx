import { t } from "./messages.ts";
import { useState, type KeyboardEvent, type ReactElement } from "react";
import type { UiComponentContext, UiReactComponentProps } from "@madarch/contract-ui";
import { Badge, Button, InlineGroup, Text } from "@madarch/ui-primitives";
import { UNKNOWN, extractProvenance, lookupGlossaryTerm, shortCommit } from "./provenance.ts";

function useGlossaryState(ctx: UiComponentContext, term: string, initialDef?: string) {
  const [open, setOpen] = useState(false);
  const [definition, setDefinition] = useState(initialDef || UNKNOWN);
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
  return { open, definition, show };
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
    onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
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

export default function ProvenanceBadgeComponent({ context }: UiReactComponentProps): ReactElement {
  const info = extractProvenance(context);
  return (
    <span
      className="ui-provenance-badge provenance-line inline-flex min-w-0 max-w-full flex-wrap items-baseline gap-1.5 text-meta text-muted"
      data-freshness={info.freshness}
      data-commit={info.commit}
      data-verified-at={info.verifiedAt}
    >
      <InlineGroup gap={1} className="items-center">
        <Badge variant="outline" className="ui-provenance-chip" title={info.source}>
          <Text>
            {t("source")} {info.source}
          </Text>
        </Badge>
        <Badge variant="outline" className="ui-provenance-chip" title={info.commit}>
          <Text>
            {t("commit")} {shortCommit(info.commit)}
          </Text>
        </Badge>
        <Badge variant="outline" className="ui-provenance-chip" title={info.verifiedAt}>
          <Text>
            {t("verified")} {info.verifiedAt}
          </Text>
        </Badge>
      </InlineGroup>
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
