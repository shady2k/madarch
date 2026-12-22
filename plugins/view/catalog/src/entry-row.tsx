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
export function EntryRow({ context, entry, onInspect }: EntryRowProps): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const triggerRef = useRef<HTMLButtonElement>(null);
  const inspect = () => {
    onInspect(triggerRef.current);
  };
  const href = entryHref(entry);
  return (
    <div className={ROW_CLS} data-testid={`catalog-row-${entry.prefix}`}>
      <div className="min-w-0">
        <h2 className="m-0 leading-5">
          <Button
            href={href}
            variant="ghost"
            size="content"
            className="!text-[length:var(--fs-body)] !font-semibold !text-ink"
          >
            {entry.label}
          </Button>
        </h2>
        <p
          className="!m-0 text-small leading-4 text-secondary [overflow-wrap:anywhere] min-[741px]:truncate"
          title={entry.about}
        >
          {entry.about}
        </p>
      </div>
      <div className="flex items-center gap-2">
        {entry.count === undefined ? null : (
          <Button href={href} variant="link" size="content" className="whitespace-nowrap tabular-nums">
            {t("record-count", { count: entry.count })}
          </Button>
        )}
        <Button
          ref={triggerRef}
          variant="ghost"
          size="sm"
          aria-label={t("about-type-label", { name: entry.label })}
          onClick={inspect}
          className="shrink-0 whitespace-nowrap"
        >
          {t("about-type")}
        </Button>
      </div>
    </div>
  );
}
