import { useRef, type ReactElement } from "react";
import { messages } from "@madarch/contract-i18n";
import type {
  UiButtonProps,
  UiIconProps,
  UiInputProps,
  UiPluginDirectoryItem,
  UiPluginDirectoryProps,
  UiReactComponentProps,
} from "@madarch/contract-ui";
import en from "../locales/en.json";
import ru from "../locales/ru.json";

const t = messages("ui.plugin-directory", { en, ru });
type Ctx = UiReactComponentProps["context"];
type Group = UiPluginDirectoryProps["groups"][number];

function matches(item: UiPluginDirectoryItem, needle: string): boolean {
  if (!needle) return true;
  return `${item.label} ${item.description ?? ""}`.toLowerCase().includes(needle);
}
export function allIds(groups: readonly Group[]): string[] {
  return groups.flatMap((group) => group.items.map((item) => item.id));
}
export function visibleGroups(groups: readonly Group[], needle: string): readonly Group[] {
  return groups
    .map((group) => ({ ...group, items: group.items.filter((item) => matches(item, needle)) }))
    .filter((group) => group.items.length > 0);
}
function SelectionTitle({ context, item }: { readonly context: Ctx; readonly item: UiPluginDirectoryItem }) {
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  const { label, aboutHref, onAbout } = item;
  const trigger = useRef<HTMLButtonElement>(null);
  const about = t("about", { name: label });
  return (
    <span className="flex min-w-0 items-center gap-2 [overflow-wrap:anywhere]">
      <span className="min-w-0 text-body font-medium text-ink">{label}</span>
      {aboutHref ? (
        <Button href={aboutHref} size="icon-sm" variant="ghost" aria-label={about} title={about} className="shrink-0">
          <Icon name="info" size={16} />
        </Button>
      ) : onAbout ? (
        <Button
          ref={trigger}
          size="icon-sm"
          variant="ghost"
          aria-label={about}
          title={about}
          className="shrink-0"
          onClick={() => {
            if (trigger.current) onAbout(trigger.current);
          }}
        >
          <Icon name="info" size={16} />
        </Button>
      ) : null}
    </span>
  );
}
export function SelectionRow({
  context,
  item,
  checked,
  onToggle,
  disabled,
}: {
  readonly context: Ctx;
  readonly item: UiPluginDirectoryItem;
  readonly checked: boolean;
  readonly onToggle?: ((id: string) => void) | undefined;
  readonly disabled?: boolean;
}): ReactElement {
  const Input = context.component<UiInputProps>("ui.input");
  return (
    <li data-testid={item.testId ?? `plugin-directory-item-${item.id}`} className="min-w-0 py-2.5">
      <div className="flex min-w-0 items-start gap-3">
        <Input
          type="checkbox"
          className="mt-0.5 shrink-0"
          checked={checked}
          disabled={disabled === true}
          aria-label={item.label}
          onChange={() => {
            onToggle?.(item.id);
          }}
        />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3">
            <SelectionTitle context={context} item={item} />
          </div>
          {item.description ? (
            <p className="m-0 text-small text-secondary [overflow-wrap:anywhere]">{item.description}</p>
          ) : null}
        </div>
      </div>
    </li>
  );
}
