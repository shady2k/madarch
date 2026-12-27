import type { ReactElement } from "react";
import {
  cn,
  type UiBadgeProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiProgressValue,
  type UiReactComponentProps,
  type UiStageItem,
  type UiStageItemProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

function progressLabel(progress: UiProgressValue): string {
  const formatted = t("progress", { value: String(progress.value), max: String(progress.max) });
  return progress.label ? `${progress.label} · ${formatted}` : formatted;
}

function StageMeta({
  context,
  item,
}: {
  readonly context: UiComponentContext;
  readonly item: UiStageItem;
}): ReactElement {
  const Badge = context.component<UiBadgeProps>("ui.badge");
  return (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-1.5">
      {item.done ? <Badge variant="code">{t("done")}</Badge> : null}
      {item.count !== undefined ? <Badge variant="outline">{String(item.count)}</Badge> : null}
      {item.meta ? <span className="text-meta text-muted">{item.meta}</span> : null}
      {item.progress ? <span className="text-meta text-secondary">{progressLabel(item.progress)}</span> : null}
    </span>
  );
}

export default function StageItemPlugin({ context, props }: UiReactComponentProps<UiStageItemProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiStageItemProps;
  const Button = context.component<UiButtonProps>("ui.button");
  const item = raw.item;
  const active = item.active === true;
  const id = item.id ?? "";
  return (
    <div
      data-stage-id={item.id}
      data-stage-active={String(active)}
      data-testid={raw.testId ?? "stage-item"}
      className={cn("ui-stage-item flex min-w-0 flex-wrap items-center gap-2", raw.className)}
    >
      <Button
        type="button"
        variant={active ? "default" : "outline"}
        size="sm"
        disabled={item.disabled === true}
        aria-pressed={active}
        onClick={() => {
          if (!item.disabled) raw.onSelect?.(id);
        }}
      >
        {item.label}
      </Button>
      <StageMeta context={context} item={item} />
    </div>
  );
}
