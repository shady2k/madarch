import type { ReactElement } from "react";
import * as ToggleGroup from "@radix-ui/react-toggle-group";

interface SegmentedChoiceProps {
  readonly label: string;
  readonly testId: string;
  readonly value: string;
  readonly options: readonly { readonly value: string; readonly label: string; readonly testId: string }[];
  readonly onChange: (value: string) => void;
  readonly disabled?: boolean;
}

const ITEM_CLASS =
  "inline-flex cursor-pointer items-center justify-center gap-1 whitespace-nowrap rounded-[var(--radius-control)] border border-transparent px-2.5 font-medium text-secondary outline-none transition-colors hover:bg-[var(--surface-hover)] hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text)] disabled:pointer-events-none disabled:opacity-50 data-[state=on]:border-[var(--border-strong)] data-[state=on]:bg-[var(--surface-active)] data-[state=on]:font-semibold data-[state=on]:text-ink";

export function SegmentedChoice({
  label,
  testId,
  value,
  options,
  onChange,
  disabled,
}: SegmentedChoiceProps): ReactElement {
  return (
    <div className="dg-seg" data-testid={testId}>
      <ToggleGroup.Root
        type="single"
        value={value}
        aria-label={label}
        className="flex items-center gap-0.5 rounded-[var(--radius-control)] border border-[var(--border-strong)] bg-[var(--surface-code)] p-0.5 dg-seg-options"
        onValueChange={(next) => {
          if (next !== "") onChange(next);
        }}
      >
        {options.map((option) => (
          <ToggleGroup.Item
            key={option.value}
            value={option.value}
            {...(disabled !== undefined ? { disabled } : {})}
            data-testid={option.testId}
            className={ITEM_CLASS}
          >
            {option.label}
          </ToggleGroup.Item>
        ))}
      </ToggleGroup.Root>
    </div>
  );
}
