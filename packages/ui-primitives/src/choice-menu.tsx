import type { ReactElement } from "react";
import { ChevronDownIcon } from "lucide-react";
import { Button } from "./button.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./dropdown-menu.tsx";
import { Text } from "./typography.tsx";
import { cn } from "./utils.ts";

export interface ChoiceMenuOption {
  readonly value: string;
  readonly label: string;
}

export interface ChoiceMenuProps {
  readonly label: string;
  readonly value: string;
  readonly options: readonly ChoiceMenuOption[];
  readonly onChange: (value: string) => void;
  readonly testId?: string;
  readonly className?: string;
  readonly disabledReason?: string | null;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly labelled?: boolean;
}

function ChoiceMenuList({
  label,
  value,
  options,
  onChange,
  testId,
}: Pick<ChoiceMenuProps, "label" | "value" | "options" | "onChange" | "testId">): ReactElement {
  return (
    <DropdownMenuContent align="start" className="max-h-80 overflow-auto">
      <DropdownMenuLabel>{label}</DropdownMenuLabel>
      <DropdownMenuSeparator />
      <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
        {options.map((option) => (
          <DropdownMenuRadioItem
            key={option.value}
            value={option.value}
            data-testid={testId === undefined ? undefined : `${testId}-${option.value}`}
          >
            {option.label}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </DropdownMenuContent>
  );
}

function choiceMenuMeta(props: ChoiceMenuProps) {
  const current = props.options.find((option) => option.value === props.value) ?? props.options[0];
  const currentLabel = current?.label ?? "";
  const disabled = props.disabledReason != null;
  const triggerText = `${props.labelled ? `${props.label}: ` : ""}${currentLabel}`;
  const rootProps = {
    ...(props.open === undefined ? {} : { open: props.open }),
    ...(props.onOpenChange === undefined ? {} : { onOpenChange: props.onOpenChange }),
  };
  const testAttr = props.testId !== undefined ? { "data-testid": props.testId } : {};
  return { currentLabel, disabled, triggerText, rootProps, testAttr };
}

export function ChoiceMenu(props: ChoiceMenuProps): ReactElement {
  const meta = choiceMenuMeta(props);
  return (
    <DropdownMenu {...meta.rootProps}>
      <DropdownMenuTrigger asChild disabled={meta.disabled}>
        <Button
          variant="outline"
          size="default"
          disabled={meta.disabled}
          disabledReason={props.disabledReason ?? ""}
          className={cn("w-full min-w-0 justify-between gap-2", props.className ?? "sm:w-48")}
          aria-label={`${props.label}: ${meta.currentLabel}`}
          {...meta.testAttr}
        >
          <Text className="min-w-0 truncate">{meta.triggerText}</Text>
          <ChevronDownIcon aria-hidden="true" size={15} className="shrink-0 text-muted" />
        </Button>
      </DropdownMenuTrigger>
      <ChoiceMenuList
        label={props.label}
        value={props.value}
        options={props.options}
        onChange={props.onChange}
        {...(props.testId !== undefined ? { testId: props.testId } : {})}
      />
    </DropdownMenu>
  );
}
