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
  readonly icon: string | undefined;
  readonly href?: string;
  readonly onSelect?: () => void;
}

function crumbHref(row: object): string | undefined {
  const path = "path" in row && Array.isArray(row.path) ? row.path.filter((p) => typeof p === "string") : [];
  if (path.length) return hashHref(...path);
  return "href" in row && typeof row.href === "string" ? row.href : undefined;
}

function crumbIcon(row: object): string | undefined {
  return "icon" in row && typeof row.icon === "string" ? row.icon : undefined;
}

function parseCrumb(row: object): Crumb | undefined {
  if (!("label" in row) || typeof row.label !== "string" || !row.label.trim()) return undefined;
  const href = crumbHref(row);
  const onSelect = "onSelect" in row && typeof row.onSelect === "function" ? (row.onSelect as () => void) : undefined;
  return {
    label: row.label,
    icon: crumbIcon(row),
    ...(href ? { href } : {}),
    ...(onSelect ? { onSelect } : {}),
  };
}

const LINK_CLASS =
  "block truncate rounded-[var(--radius-control)] text-secondary no-underline outline-none hover:text-ink hover:underline focus-visible:ring-2 focus-visible:ring-ink";

function CrumbContent({
  context,
  item,
  current,
}: {
  readonly context: UiComponentContext;
  readonly item: Crumb;
  readonly current: boolean;
}) {
  if (current)
    return (
      <span aria-current="page" className="truncate text-ink">
        {item.label}
      </span>
    );
  const Button = context.component<UiButtonProps>("ui.button");
  if (item.onSelect)
    return (
      <Button type="button" variant="ghost" size="content" className={LINK_CLASS} onClick={item.onSelect}>
        {item.label}
      </Button>
    );
  if (!item.href) return <span className="truncate">{item.label}</span>;
  if (item.icon)
    return (
      <Button href={item.href} variant="link" size="content" icon={item.icon} fit>
        {item.label}
      </Button>
    );
  return (
    <a href={item.href} className={LINK_CLASS}>
      {item.label}
    </a>
  );
}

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
  return (
    <Fragment>
      {separator ? (
        <li aria-hidden="true" role="presentation" className="inline-flex shrink-0 items-center text-muted">
          /
        </li>
      ) : null}
      <li className="inline-flex min-w-0 items-center gap-1.5">
        <CrumbContent context={context} item={item} current={isLast} />
      </li>
    </Fragment>
  );
}

export default function BreadcrumbComponent({
  context,
  props,
}: UiReactComponentProps<UiBreadcrumbProps>): ReactElement | null {
  const typed = props ?? (record(context.props) as UiBreadcrumbProps | undefined);
  const raw = typed?.items ?? record(context.data)?.items ?? context.data;
  const items = Array.isArray(raw)
    ? raw.flatMap((item) => {
        const row = record(item);
        return row ? (parseCrumb(row) ?? []) : [];
      })
    : [];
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
              isLast={
                idx === items.length - 1 && (items.length > 1 ? typed?.linkLast !== true : !item.href && !item.onSelect)
              }
            />
          );
        })}
      </ol>
    </nav>
  );
}
