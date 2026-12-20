import { t } from "./messages.ts";
import { Fragment, type ReactElement } from "react";
import { hashHref, record, type UiReactComponentProps } from "@madarch/contract-ui";
import { Text, TextLink } from "@madarch/ui-primitives";

interface Crumb {
  readonly label: string;
  readonly href?: string;
}

function parseCrumb(raw: unknown): Crumb | undefined {
  const row = record(raw);
  if (!row || typeof row.label !== "string" || !row.label.trim()) return undefined;
  const path = Array.isArray(row.path) ? row.path.filter((p): p is string => typeof p === "string") : [];
  const href = path.length ? hashHref(...path) : typeof row.href === "string" ? row.href : undefined;
  return { label: row.label, ...(href ? { href } : {}) };
}

export default function BreadcrumbComponent({ context }: UiReactComponentProps): ReactElement | null {
  const raw: unknown = context.props?.items ?? record(context.data)?.items ?? context.data;
  const items = Array.isArray(raw) ? raw.map(parseCrumb).filter((c): c is Crumb => c !== undefined) : [];
  if (!items.length) return null;

  return (
    <nav
      aria-label={t("breadcrumb")}
      className="ui-breadcrumb flex flex-wrap items-center gap-1.5 text-small text-muted"
    >
      {items.map((item, idx) => {
        const isLast = idx === items.length - 1;
        return (
          <Fragment key={`${item.label}-${String(idx)}`}>
            {idx > 0 ? <span aria-hidden="true">/</span> : null}
            {!isLast && item.href ? (
              <TextLink href={item.href} className="text-secondary no-underline hover:text-ink hover:underline">
                {item.label}
              </TextLink>
            ) : (
              <Text aria-current={isLast ? "page" : undefined} className={isLast ? "font-medium text-ink" : undefined}>
                {item.label}
              </Text>
            )}
          </Fragment>
        );
      })}
    </nav>
  );
}
