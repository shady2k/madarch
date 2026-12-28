import type { ReactElement } from "react";
import * as ToggleGroup from "@radix-ui/react-toggle-group";
import { cn, type UiReactComponentProps, type UiSegmentedChoiceProps } from "@madarch/contract-ui";

const GROUP_CLASS =
  "flex items-center gap-0.5 rounded-[var(--radius-control)] border border-[var(--border-strong)] bg-[var(--surface-code)] p-0.5 dg-seg-options";
const ITEM_CLASS =
  "inline-flex cursor-pointer items-center justify-center gap-1 whitespace-nowrap rounded-[var(--radius-control)] border border-transparent px-2.5 font-medium text-secondary outline-none transition-colors hover:bg-[var(--surface-hover)] hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text)] disabled:pointer-events-none disabled:opacity-50 data-[state=on]:border-[var(--border-strong)] data-[state=on]:bg-[var(--surface-active)] data-[state=on]:font-semibold data-[state=on]:text-ink";

function groupProps(raw: UiSegmentedChoiceProps) {
  return {
    ...(raw.disabled === undefined ? {} : { disabled: raw.disabled }),
    ...(raw["aria-describedby"] === undefined ? {} : { "aria-describedby": raw["aria-describedby"] }),
    ...(raw["aria-labelledby"] === undefined ? {} : { "aria-labelledby": raw["aria-labelledby"] }),
  };
}

function optionTestId(
  option: UiSegmentedChoiceProps["options"][number],
  testId: string | undefined,
): string | undefined {
  if (option.testId !== undefined) return option.testId;
  return testId === undefined ? undefined : `${testId}-${option.value}`;
}

function optionDisabled(raw: UiSegmentedChoiceProps, option: UiSegmentedChoiceProps["options"][number]): boolean {
  return raw.disabled === true || option.disabled === true;
}

export default function SegmentedChoicePlugin({
  context,
  props,
}: UiReactComponentProps<UiSegmentedChoiceProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiSegmentedChoiceProps;
  const testId = raw.testId ?? raw["data-testid"];
  const compact = raw.size === "compact";
  return (
    <div
      className={cn("dg-seg", raw.className)}
      data-size={raw.size ?? "default"}
      data-fit={raw.fit ? "true" : "false"}
      {...(testId === undefined ? {} : { "data-testid": testId })}
    >
      <ToggleGroup.Root
        type="single"
        value={raw.value}
        aria-label={raw.label}
        onValueChange={(next) => {
          if (next !== "") raw.onChange(next);
        }}
        {...groupProps(raw)}
        className={cn(GROUP_CLASS, compact && "h-[var(--control-page)]", raw.fit && "w-fit")}
      >
        {raw.options.map((option) => (
          <ToggleGroup.Item
            key={option.value}
            value={option.value}
            disabled={optionDisabled(raw, option)}
            data-testid={optionTestId(option, testId)}
            className={cn(ITEM_CLASS, compact && "px-2 text-small")}
          >
            {option.dot && raw.value === option.value ? (
              <span
                aria-hidden="true"
                data-testid={testId === undefined ? undefined : `${testId}-dot`}
                className="inline-block size-1.5 shrink-0 rounded-full bg-[var(--facet-code)]"
              />
            ) : null}
            {option.label}
          </ToggleGroup.Item>
        ))}
      </ToggleGroup.Root>
    </div>
  );
}
