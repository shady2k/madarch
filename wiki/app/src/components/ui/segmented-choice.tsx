import type { ReactElement } from 'react';
import * as ToggleGroup from '@radix-ui/react-toggle-group';

/**
 * A segmented choice. Radix owns single selection, roving focus and the pressed state.
 *
 * The choice carries no caption above it (ALX-3062): the label is the group's accessible name — a reader's screen reader
 * still hears it — while the row shows only the segments, at the one control height of the row it stands in.
 */
export function SegmentedChoice({ label, testId, value, options, onChange, disabled = false }: {
  label: string;
  testId: string;
  value: string;
  options: readonly { value: string; label: string; testId: string }[];
  onChange: (value: string) => void;
  disabled?: boolean;
}): ReactElement {
  return (
    <div className="dg-seg" data-testid={testId}>
      <ToggleGroup.Root
        type="single"
        value={value}
        aria-label={label}
        className="flex items-center gap-0.5 rounded-[var(--radius-control)] border border-[var(--border-strong)] bg-[var(--surface-code)] p-0.5 dg-seg-options"
        onValueChange={(next) => { if (next !== '') onChange(next); }}
      >
        {options.map((option) => (
          <ToggleGroup.Item
            key={option.value}
            value={option.value}
            disabled={disabled}
            data-testid={option.testId}
            className="inline-flex cursor-pointer items-center justify-center gap-1 whitespace-nowrap rounded-[var(--radius-control)] border border-transparent px-2.5 font-medium text-secondary outline-none transition-colors hover:bg-[var(--surface-hover)] hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text)] disabled:pointer-events-none disabled:opacity-50 data-[state=on]:border-[var(--border-strong)] data-[state=on]:bg-[var(--surface-active)] data-[state=on]:font-semibold data-[state=on]:text-ink"
          >
            {option.label}
          </ToggleGroup.Item>
        ))}
      </ToggleGroup.Root>
    </div>
  );
}
