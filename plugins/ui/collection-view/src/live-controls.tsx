import type { ReactElement } from "react";
import {
  cn,
  type UiButtonProps,
  type UiCollectionViewProps,
  type UiComponentContext,
  type UiSegmentedChoiceProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

function first(a: string | undefined, b: string | undefined): string | undefined {
  return a ?? b;
}

function streamMode(raw: UiCollectionViewProps): "none" | "live" | "paused" {
  const value = raw.liveStream ?? raw["live-stream"];
  return value === "live" || value === "paused" ? value : "none";
}

function bufferMode(raw: UiCollectionViewProps): "none" | "paused" | "scroll" {
  const value = raw.liveBuffer ?? raw["live-buffer"];
  return value === "paused" || value === "scroll" ? value : "none";
}

export function LiveStreamToggle({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiCollectionViewProps;
}): ReactElement | null {
  const mode = streamMode(raw);
  if (mode === "none") return null;
  const SegmentedChoice = context.component<UiSegmentedChoiceProps>("ui.segmented-choice");
  const liveLabel = first(raw.liveLabelLive, raw["live-label-live"]) ?? t("live-live");
  const pausedLabel = first(raw.liveLabelPaused, raw["live-label-paused"]) ?? t("live-paused");
  const label = t("live-stream-label");
  return (
    <div
      className="flex min-w-0 flex-wrap items-center justify-end gap-1"
      data-testid="live-stream-toggle"
      role="group"
      aria-label={label}
    >
      <SegmentedChoice
        value={mode}
        label={label}
        testId="live-stream"
        options={[
          { value: "live", label: liveLabel, dot: true, testId: "live-stream-live" },
          { value: "paused", label: pausedLabel, testId: "live-stream-paused" },
        ]}
        onChange={(next) => {
          if ((next === "live" || next === "paused") && next !== mode) raw.onLiveModeChange?.(next);
        }}
      />
    </div>
  );
}

function bufferCopy(raw: UiCollectionViewProps) {
  const count =
    first(
      raw.liveBufferCount === undefined ? undefined : String(raw.liveBufferCount),
      raw["live-buffer-count"] === undefined ? undefined : String(raw["live-buffer-count"]),
    ) ?? "0";
  const message = first(raw.liveBufferMessage, raw["live-buffer-message"]) ?? t("live-buffer-message");
  const label = message.includes("{{count}}") ? message.replace("{{count}}", count) : `+${count} ${message}`;
  const action = first(raw.liveBufferAction, raw["live-buffer-action"]) ?? t("live-buffer-action");
  return { label, action };
}

export function LiveBufferBar({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiCollectionViewProps;
}): ReactElement | null {
  const mode = bufferMode(raw);
  if (mode === "none") return null;
  const Button = context.component<UiButtonProps>("ui.button");
  const { label, action } = bufferCopy(raw);
  return (
    <div
      role="status"
      data-testid="live-buffer-bar"
      data-live-buffer={mode}
      className={cn(
        "flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-[var(--radius-card)] border border-[var(--border-subtle)] bg-[var(--surface-code)] px-3 py-2 text-small",
      )}
    >
      <span data-testid="live-buffer-count" className="font-medium text-ink">
        {label}
      </span>
      <Button
        type="button"
        size="sm"
        variant="outline"
        data-testid="live-buffer-action"
        onClick={() => {
          raw.onLiveFlush?.();
        }}
      >
        {action}
      </Button>
    </div>
  );
}
