import type { ReactElement } from "react";
import { hashHref, type UiComponentContext, type UiIconProps } from "@madarch/contract-ui";
import type { Item } from "./data.ts";

const LINK_CLS =
  "flex min-w-0 items-center justify-between gap-2 rounded-[var(--radius-row)] px-1 py-0.5 text-ink no-underline transition-colors duration-150 hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink";

function ReadingRoute({
  context,
  item,
}: {
  readonly context: UiComponentContext;
  readonly item: Pick<Item, "label" | "href"> & { readonly description?: string };
}): ReactElement {
  const Icon = context.component<UiIconProps>("ui.icon");
  return (
    <li className="py-2 first:pt-1 last:pb-0.5" data-component="ReadingRoute">
      <a href={item.href} className={LINK_CLS}>
        <span className="min-w-0 flex-1">
          <span className="block break-words text-[15px] leading-[1.4] [overflow-wrap:anywhere]">{item.label}</span>
          {item.description ? (
            <span className="mt-0.5 block break-words text-[13px] leading-[1.4] text-muted [overflow-wrap:anywhere]">
              {item.description}
            </span>
          ) : null}
        </span>
        <Icon name="chevron-right" size={14} className="shrink-0 text-muted" decorative />
      </a>
    </li>
  );
}

export function ReadingGroup({
  context,
  title,
  path,
  items,
  emptyMessage,
}: {
  readonly context: UiComponentContext;
  readonly title: string;
  readonly path?: readonly string[];
  readonly items: readonly (Pick<Item, "label" | "href"> & { readonly description?: string })[];
  readonly emptyMessage?: string;
}): ReactElement {
  const heading = path?.length ? (
    <a href={hashHref(...path)} className="break-words text-ink no-underline hover:underline [overflow-wrap:anywhere]">
      {title}
    </a>
  ) : (
    title
  );
  return (
    <section className="home-reading-group flex min-w-0 flex-col gap-2" data-component="ReadingGroup">
      <h3 className="m-0 border-b border-line pb-1.5 text-[16px] font-semibold leading-[1.35] text-ink [font-family:var(--font-serif)]">
        {heading}
      </h3>
      {items.length ? (
        <ul className="m-0 list-none divide-y divide-line p-0">
          {items.map((item, idx) => (
            <ReadingRoute key={`${item.href}-${String(idx)}`} context={context} item={item} />
          ))}
        </ul>
      ) : (
        <p className="m-0 text-small text-muted">{emptyMessage}</p>
      )}
    </section>
  );
}
