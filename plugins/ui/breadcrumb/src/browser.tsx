import { t } from "./messages.ts";
import { Fragment, type ReactElement } from "react";
import {
  hashHref,
  record,
  type UiBreadcrumbProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiReactComponentProps,
} from "@madarch/contract-ui";

interface Crumb {
  readonly label: string;
  readonly href?: string;
  readonly onSelect?: () => void;
}

function crumbHref(row: { readonly href?: unknown; readonly path?: unknown }): string | undefined {
  const path = Array.isArray(row.path) ? row.path.filter((p): p is string => typeof p === "string") : [];
  if (path.length) return hashHref(...path);
  return typeof row.href === "string" ? row.href : undefined;
}

function parseCrumb(raw: unknown): Crumb | undefined {
  const row = record(raw) as Partial<Record<keyof Crumb | "path", unknown>> | undefined;
  if (!row || typeof row.label !== "string" || !row.label.trim()) return undefined;
  const href = crumbHref(row);
  const onSelect = typeof row.onSelect === "function" ? (row.onSelect as () => void) : undefined;
  return {
    label: row.label,
    ...(href ? { href } : {}),
    ...(onSelect ? { onSelect } : {}),
  };
}

const LINK_CLASS =
  "block truncate rounded-[var(--radius-control)] text-secondary no-underline outline-none hover:text-ink hover:underline focus-visible:ring-2 focus-visible:ring-ink";

function CrumbItem({
  context,
  item,
  separator,
  isLast,
}: {
  readonly context: UiComponentContext;
  readonly item: Crumb;
  readonly separator: boolean;
  readonly isLast: boolean;
}) {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Fragment>
      {separator ? (
        <li aria-hidden="true" role="presentation" className="inline-flex shrink-0 items-center text-muted">
          /
        </li>
      ) : null}
      <li className="inline-flex min-w-0 items-center gap-1.5">
        {!isLast && item.onSelect ? (
          <Button type="button" variant="ghost" size="content" className={LINK_CLASS} onClick={item.onSelect}>
            {item.label}
          </Button>
        ) : !isLast && item.href ? (
          <a href={item.href} className={LINK_CLASS}>
            {item.label}
          </a>
        ) : (
          <span aria-current={isLast ? "page" : undefined} className={isLast ? "truncate text-ink" : "truncate"}>
            {item.label}
          </span>
        )}
      </li>
    </Fragment>
  );
}

export default function BreadcrumbComponent({
  context,
  props,
}: UiReactComponentProps<UiBreadcrumbProps>): ReactElement | null {
  const typed = props ?? (record(context.props) as UiBreadcrumbProps | undefined);
  const raw: unknown = typed?.items ?? record(context.data)?.items ?? context.data;
  const items = Array.isArray(raw) ? raw.map(parseCrumb).filter((c): c is Crumb => c !== undefined) : ([] as Crumb[]);
  if (!items.length) return null;

  return (
    <nav aria-label={t("breadcrumb")} data-testid="trail" className="ui-breadcrumb page-trail">
      <ol className="m-0 flex list-none flex-wrap items-center gap-[var(--crumb-gap)] p-0 text-meta text-secondary">
        {items.map((item, idx) => {
          const previous = idx > 0 ? items[idx - 1] : undefined;
          return (
            <CrumbItem
              key={`${item.label}-${String(idx)}`}
              context={context}
              item={item}
              separator={previous !== undefined && !previous.label.endsWith("/")}
              isLast={idx === items.length - 1 && (items.length > 1 || (!item.href && !item.onSelect))}
            />
          );
        })}
      </ol>
    </nav>
  );
}
