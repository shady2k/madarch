import { useRef, type ReactElement } from "react";
import type { UiButtonProps, UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { entryHref, type CatalogEntry } from "./model.ts";

const ROW_CLS =
  "grid min-w-0 items-center gap-x-3 gap-y-0.5 border-b border-line py-1 min-[741px]:grid-cols-[minmax(0,1fr)_auto] min-[741px]:px-1";
type EntryRowProps = {
  readonly context: UiComponentContext;
  readonly entry: CatalogEntry;
  readonly onInspect: (trigger: HTMLElement | null) => void;
};
function EntryActions({ context, entry, onInspect }: EntryRowProps): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const Pin = context.hasReactComponent?.("nav.sidebar.pin") ? context.component("nav.sidebar.pin") : undefined;
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <div className="flex items-center gap-2">
      {entry.count === undefined ? null : (
        <Button href={entryHref(entry)} variant="link" size="content" className="whitespace-nowrap tabular-nums">
          {t("record-count", { count: entry.count })}
        </Button>
      )}
      {Pin ? <Pin operation={entry.listOp} label={entry.label} /> : null}
      <Button
        ref={trigger}
        variant="ghost"
        size="sm"
        aria-label={t("about-type-label", { name: entry.label })}
        onClick={() => {
          onInspect(trigger.current);
        }}
        className="shrink-0 whitespace-nowrap"
      >
        {t("about-type")}
      </Button>
    </div>
  );
}

export function EntryRow(props: EntryRowProps): ReactElement {
  const { context, entry } = props;
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div className={ROW_CLS} data-testid={`catalog-row-${entry.prefix}`}>
      <div className="min-w-0">
        <div>
          <Button
            href={entryHref(entry)}
            variant="ghost"
            size="content"
            className="!text-body !font-semibold !text-ink"
          >
            {entry.label}
          </Button>
        </div>
        <p
          className="!m-0 text-small leading-4 text-secondary [overflow-wrap:anywhere] min-[741px]:truncate"
          title={entry.about}
        >
          {entry.about}
        </p>
      </div>
      <EntryActions {...props} />
    </div>
  );
}
