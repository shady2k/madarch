import type { ReactElement, ReactNode } from "react";
import {
  cn,
  type UiCollectionMessageKind,
  type UiCollectionMessageProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

const ROLES: Partial<Record<UiCollectionMessageKind, string>> = {
  empty: "status",
  filter: "status",
  message: "status",
};

function selectedMessage(raw: UiCollectionMessageProps): string | undefined {
  if (typeof raw.selected !== "number") return undefined;
  return t("selected", { selected: raw.selected, total: raw.total ?? 0 });
}

function shownMessage(raw: UiCollectionMessageProps): string | undefined {
  if (typeof raw.shown !== "number" || typeof raw.total !== "number") return undefined;
  return t("shown", { shown: raw.shown, total: raw.total });
}

function countMessage(raw: UiCollectionMessageProps): string | undefined {
  if (typeof raw.count !== "number") return undefined;
  return t("count", { count: raw.count });
}

function fallbackText(kind: UiCollectionMessageKind): string {
  if (kind === "empty" || kind === "filter") return t(kind);
  return kind === "message" ? t("message") : "";
}

function messageText(raw: UiCollectionMessageProps, kind: UiCollectionMessageKind): string {
  if (typeof raw.text === "string") return raw.text;
  const computed = [selectedMessage(raw), shownMessage(raw), countMessage(raw)].find((value) => value !== undefined);
  return computed ?? fallbackText(kind);
}

function hasStructuredText(raw: UiCollectionMessageProps): boolean {
  return raw.title !== undefined || raw.description !== undefined;
}

function isStructured(raw: UiCollectionMessageProps): boolean {
  return Boolean(raw.title || raw.description || raw.action);
}

function StructuredText({
  raw,
  kind,
}: {
  readonly raw: UiCollectionMessageProps;
  readonly kind: UiCollectionMessageKind;
}): ReactElement {
  const titleClass =
    kind === "empty"
      ? "block text-h2 leading-[var(--fs-h2-line)] font-semibold text-ink [font-family:var(--font-serif)]"
      : "block text-body font-medium text-ink";
  return (
    <>
      {raw.title ? <span className={titleClass}>{raw.title}</span> : null}
      {raw.description ? <span className="block text-small text-secondary">{raw.description}</span> : null}
      {raw.text ? <span className="block text-small text-muted">{raw.text}</span> : null}
    </>
  );
}

function messageContent(raw: UiCollectionMessageProps, kind: UiCollectionMessageKind): ReactNode {
  if (raw.children !== undefined && raw.children !== null) return raw.children as ReactNode;
  if (hasStructuredText(raw)) return <StructuredText raw={raw} kind={kind} />;
  return messageText(raw, kind) || null;
}

function structuredClassName(className: string | undefined): string {
  return cn("flex flex-col gap-1.5", className?.includes("items-") ? undefined : "items-start", className);
}

export default function CollectionMessage({
  context,
  props,
}: UiReactComponentProps<UiCollectionMessageProps>): ReactElement {
  const raw = (props ?? context.props) as UiCollectionMessageProps;
  const kind = raw.kind ?? "message";
  const role = raw.role ?? ROLES[kind];
  const testId = raw.testId ?? raw["data-testid"] ?? "collection-message";
  const content = messageContent(raw, kind);
  if (isStructured(raw)) {
    return (
      <div role={role} className={structuredClassName(raw.className)} data-testid={testId}>
        {content}
        {raw.action as ReactNode}
      </div>
    );
  }
  if (kind === "count") {
    return (
      <span role={role} className={cn("text-meta text-muted tabular-nums", raw.className)} data-testid={testId}>
        {content}
      </span>
    );
  }
  return (
    <p role={role} className={cn("m-0 text-small text-muted", raw.className)} data-testid={testId}>
      {content}
    </p>
  );
}
