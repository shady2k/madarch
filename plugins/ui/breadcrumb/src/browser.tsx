import { t } from "./messages.ts";
import { Fragment, type ReactElement } from "react";
import { hashHref, record, type UiReactComponentProps } from "@madarch/contract-ui";

interface Crumb {
  readonly label: string;
  readonly href?: string;
}

function parseCrumb(raw: unknown): Crumb | undefined {
  const row: Partial<Record<keyof Crumb | "path", unknown>> | undefined = record(raw);
  if (!row || typeof row.label !== "string" || !row.label.trim()) return undefined;
  const path = Array.isArray(row.path) ? row.path.filter((p): p is string => typeof p === "string") : [];
  const href = path.length ? hashHref(...path) : typeof row.href === "string" ? row.href : undefined;
  return { label: row.label, ...(href ? { href } : {}) };
}

const LINK_CLASS =
  "block truncate rounded-[var(--radius-control)] text-secondary no-underline outline-none hover:text-ink hover:underline focus-visible:ring-2 focus-visible:ring-ink";

function CrumbItem({ item, idx, isLast }: { readonly item: Crumb; readonly idx: number; readonly isLast: boolean }) {
  return (
    <Fragment>
      {idx > 0 ? (
        <li aria-hidden="true" role="presentation" className="inline-flex shrink-0 items-center text-muted">
          /
        </li>
      ) : null}
      <li className="inline-flex min-w-0 items-center gap-1.5">
        {!isLast && item.href ? (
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

export default function BreadcrumbComponent({ context }: UiReactComponentProps): ReactElement | null {
  const raw: unknown = context.props?.items ?? record(context.data)?.items ?? context.data;
  const items = Array.isArray(raw) ? raw.map(parseCrumb).filter((c): c is Crumb => c !== undefined) : [];
  if (!items.length) return null;

  return (
    <nav aria-label={t("breadcrumb")} data-testid="trail" className="ui-breadcrumb page-trail">
      <ol className="m-0 flex list-none flex-wrap items-center gap-[var(--crumb-gap)] p-0 text-meta text-secondary">
        {items.map((item, idx) => (
          <CrumbItem key={`${item.label}-${String(idx)}`} item={item} idx={idx} isLast={idx === items.length - 1} />
        ))}
      </ol>
    </nav>
  );
}
