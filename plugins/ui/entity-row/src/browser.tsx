import type { ReactElement, ReactNode } from "react";
import {
  cn,
  type UiButtonProps,
  type UiComponentContext,
  type UiEntityRowProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";

function rowLabel(p: { readonly context: UiComponentContext; readonly raw: UiEntityRowProps }): ReactNode {
  const { context, raw } = p;
  if (raw.href && !raw.disabled) {
    return (
      <a
        href={raw.href}
        className="break-words font-medium text-ink underline-offset-2 hover:underline"
        {...(raw["aria-label"] ? { "aria-label": raw["aria-label"] } : {})}
      >
        {raw.label as ReactNode}
      </a>
    );
  }
  if (raw.onOpen && !raw.disabled) {
    const Button = context.component<UiButtonProps>("ui.button");
    return (
      <Button
        type="button"
        variant="link"
        size="content"
        className="text-left text-ink"
        {...(raw["aria-label"] ? { "aria-label": raw["aria-label"] } : {})}
        onClick={raw.onOpen}
      >
        {raw.label as ReactNode}
      </Button>
    );
  }
  return <span className="break-words font-medium text-ink">{raw.label as ReactNode}</span>;
}

function rowAttrs(raw: UiEntityRowProps): Record<string, unknown> {
  const attrs: Record<string, unknown> = {};
  if (raw.tabIndex !== undefined) attrs.tabIndex = raw.tabIndex;
  if (raw.selected) attrs["data-selected"] = "true";
  return attrs;
}

function hasSecondary(raw: UiEntityRowProps): boolean {
  return Boolean(raw.context || raw.source || raw.meta);
}

function RowMeta({ raw }: { readonly raw: UiEntityRowProps }): ReactElement | null {
  if (!hasSecondary(raw)) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-meta text-muted">
      {raw.context as ReactNode}
      {raw.source as ReactNode}
      {raw.meta as ReactNode}
    </div>
  );
}

export default function EntityRow({ context, props }: UiReactComponentProps<UiEntityRowProps>): ReactElement {
  const raw = (props ?? context.props) as UiEntityRowProps;
  const testId = raw.testId ?? raw["data-testid"] ?? "entity-row";
  return (
    <div
      id={raw.id}
      title={raw.title}
      role={raw.role}
      className={cn("flex min-w-0 flex-col gap-1", raw.disabled ? "opacity-60" : "", raw.className)}
      {...rowAttrs(raw)}
      data-testid={testId}
    >
      <div className="flex min-w-0 items-start gap-3">
        {raw.leading as ReactNode}
        <div className="min-w-0 flex-1">
          {rowLabel({ context, raw })}
          {raw.description ? (
            <div className="break-words text-small text-secondary">{raw.description as ReactNode}</div>
          ) : null}
          <RowMeta raw={raw} />
        </div>
        {raw.trailing as ReactNode}
      </div>
      {raw.actions ? <div className="flex flex-wrap items-center gap-1.5">{raw.actions as ReactNode}</div> : null}
    </div>
  );
}
