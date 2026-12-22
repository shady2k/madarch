import { useRef, type ReactElement } from "react";
import type { UiButtonProps, UiComponentContext, UiIconProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { entryHref, openEntryLabel, type CatalogEntry } from "./model.ts";

const ROW_CLS =
  "grid w-full grid-cols-1 items-center gap-2 border-b border-[var(--border-subtle)] px-1.5 py-3 text-left transition-colors duration-150 hover:bg-[var(--surface-hover)] min-[741px]:grid-cols-[minmax(0,1fr)_auto] min-[741px]:gap-3 min-[741px]:px-2.5 min-[741px]:py-2.5";

const OPEN_CLS = "shrink-0 whitespace-nowrap font-medium tabular-nums";
const ABOUT_CLS = "shrink-0 whitespace-nowrap text-secondary";
type EntryRowProps = {
  readonly context: UiComponentContext;
  readonly entry: CatalogEntry;
  readonly onInspect: (trigger: HTMLElement | null) => void;
};
export function EntryRow({ context, entry, onInspect }: EntryRowProps): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const triggerRef = useRef<HTMLButtonElement>(null);
  const inspect = () => {
    onInspect(triggerRef.current);
  };
  return (
    <div className={ROW_CLS} data-testid={`catalog-row-${entry.prefix}`}>
      <div className="min-w-0">
        <div className="text-[var(--fs-body)] font-medium text-ink">{entry.label}</div>
        <div className="text-[var(--fs-small)] font-normal text-secondary [overflow-wrap:anywhere]">{entry.about}</div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 min-[741px]:flex-nowrap">
        <Button href={entryHref(entry)} variant="outline" size="sm" className={OPEN_CLS}>
          {openEntryLabel(entry)}
        </Button>
        <Button
          ref={triggerRef}
          variant="ghost"
          size="sm"
          aria-label={t("about-type-label", { name: entry.label })}
          onClick={inspect}
          className={ABOUT_CLS}
        >
          {t("about-type")}
        </Button>
      </div>
    </div>
  );
}

export function AreaChevron({ context, open }: { readonly context: UiComponentContext; readonly open: boolean }) {
  const Icon = context.component<UiIconProps>("ui.icon");
  return <Icon name={open ? "chevron-down" : "chevron-right"} size={14} className="shrink-0 text-secondary" />;
}
