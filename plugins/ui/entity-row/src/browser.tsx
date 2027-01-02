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
        {raw.label}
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
        {raw.label}
      </Button>
    );
  }
  return <span className="break-words font-medium text-ink">{raw.label}</span>;
}

function rowAttrs(raw: UiEntityRowProps) {
  return {
    ...(raw.tabIndex !== undefined ? { tabIndex: raw.tabIndex } : {}),
    ...(raw.selected ? { "data-selected": "true" } : {}),
  };
}

function hasSecondary(raw: UiEntityRowProps): boolean {
  return Boolean(raw.context || raw.source || raw.meta);
}

function RowMeta({ raw }: { readonly raw: UiEntityRowProps }): ReactElement | null {
  if (!hasSecondary(raw)) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-meta text-muted">
      {raw.context}
      {raw.source}
      {raw.meta}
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
        {raw.leading}
        <div className="min-w-0 flex-1">
          {rowLabel({ context, raw })}
          {raw.description ? <div className="break-words text-small text-secondary">{raw.description}</div> : null}
          <RowMeta raw={raw} />
        </div>
        {raw.trailing}
      </div>
      {raw.actions ? <div className="flex flex-wrap items-center gap-1.5">{raw.actions}</div> : null}
    </div>
  );
}
