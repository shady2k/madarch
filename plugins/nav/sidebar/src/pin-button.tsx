import { type UiButtonProps, type UiIconProps, type UiReactComponentProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { togglePin, usePins } from "./pins.ts";

export default function PinButton({ context, props }: UiReactComponentProps) {
  const pins = usePins();
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  const { operation, label } = props ?? {};
  if (typeof operation !== "string" || typeof label !== "string") return null;
  const pinned = pins.has(operation);
  const title = pinned ? t("unpin", { name: label }) : t("pin", { name: label });
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      title={title}
      aria-label={title}
      aria-pressed={pinned}
      onClick={() => {
        togglePin(operation);
      }}
    >
      <Icon name="pin" size={16} decorative />
    </Button>
  );
}
