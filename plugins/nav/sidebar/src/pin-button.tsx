import {
  navigationViewKey,
  type UiButtonProps,
  type UiIconProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { togglePin, usePins } from "./pins.ts";

export default function PinButton({ context, props }: UiReactComponentProps) {
  const pins = usePins(context.navigation);
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  const { operation, view, label } = props ?? {};
  if (typeof operation !== "string" || typeof view !== "string" || typeof label !== "string") return null;
  if (!context.navigation && context.operations.some(({ name }) => name === "workspace.navigation")) return null;
  const target = { operation, view };
  const pinned = pins.has(navigationViewKey(target));
  const title = pinned ? t("unpin", { name: label }) : t("pin", { name: label });
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      title={title}
      aria-label={title}
      aria-pressed={pinned}
      onClick={() => {
        togglePin(context.navigation, target);
      }}
    >
      <Icon name="pin" size={16} decorative />
    </Button>
  );
}
