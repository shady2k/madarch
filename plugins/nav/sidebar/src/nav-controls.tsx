import type { ReactElement } from "react";
import { hashHref, type UiButtonProps, type UiComponentContext, type UiIconProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";

export function GroupToggle({
  context,
  label,
  open,
  onToggle,
}: {
  readonly context: UiComponentContext;
  readonly label: string;
  readonly open: boolean;
  readonly onToggle: () => void;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  return (
    <Button
      variant="ghost"
      size="content"
      className="nav-group w-full justify-start px-[10px] py-[9px]"
      aria-expanded={open}
      onClick={onToggle}
    >
      <span className={open ? "rotate-90" : undefined}>
        <Icon name="chevron-right" size={14} />
      </span>
      <Icon name="folder" size={16} />
      <span>{label}</span>
    </Button>
  );
}

const SYSTEM = {
  runs: { operation: "fill.status", icon: "history", text: () => t("runs"), className: "" },
  logs: { operation: "fill.status", icon: "scroll-text", text: () => t("logs"), className: "" },
  sources: {
    operation: "repository.list",
    icon: "folder-git-2",
    text: () => t("sources"),
    className: "sticky bottom-0 mt-auto border-t border-line bg-chrome",
  },
} as const;

export function SystemLink({
  context,
  id,
  route,
  onNavigate,
}: {
  readonly context: UiComponentContext;
  readonly id: keyof typeof SYSTEM;
  readonly route: readonly string[];
  readonly onNavigate: (() => void) | undefined;
}): ReactElement | null {
  const item = SYSTEM[id];
  const Icon = context.component<UiIconProps>("ui.icon");
  if (!context.operations.some(({ name }) => name === item.operation)) return null;
  const active = route[0] === id;
  return (
    <a
      href={hashHref(id)}
      aria-current={active ? "page" : undefined}
      onClick={onNavigate}
      className={`nav-link flex items-center gap-2.5 rounded-[var(--radius-row)] px-[10px] py-[9px] text-small no-underline ${active ? "nav-current bg-[var(--surface-active)] text-ink" : "text-secondary hover:bg-[var(--surface-hover)] hover:text-ink"} ${item.className}`}
    >
      <Icon name={item.icon} size={16} />
      {item.text()}
    </a>
  );
}
