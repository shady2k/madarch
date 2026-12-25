import type { ReactElement, ReactNode } from "react";
import {
  cn,
  type UiComponentContext,
  type UiDisclosureProps,
  type UiReactComponentProps,
  type UiRecordSummaryItem,
  type UiRecordSummaryProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { PrimarySection, SummaryList } from "./summary-list.tsx";

const str = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value : undefined);

function summaryItems(raw: UiRecordSummaryProps): readonly UiRecordSummaryItem[] {
  const source = raw.items ?? raw.properties ?? [];
  return Array.isArray(source) ? (source as readonly UiRecordSummaryItem[]) : [];
}

function splitItems(raw: UiRecordSummaryProps): {
  readonly primary: readonly UiRecordSummaryItem[];
  readonly technical: readonly UiRecordSummaryItem[];
} {
  const all = summaryItems(raw);
  if (raw.technicalItems !== undefined) {
    return {
      primary: all.filter((item) => !item.technical),
      technical: Array.isArray(raw.technicalItems) ? (raw.technicalItems as readonly UiRecordSummaryItem[]) : [],
    };
  }
  return { primary: all.filter((item) => !item.technical), technical: all.filter((item) => item.technical) };
}

function onlyChildren(
  raw: UiRecordSummaryProps,
  primary: readonly UiRecordSummaryItem[],
  technical: readonly UiRecordSummaryItem[],
  children: ReactNode,
): boolean {
  return !primary.length && !technical.length && str(raw.title) === undefined && children !== undefined;
}

function noRecords(
  raw: UiRecordSummaryProps,
  primary: readonly UiRecordSummaryItem[],
  technical: readonly UiRecordSummaryItem[],
  children: ReactNode,
): boolean {
  return !primary.length && !technical.length && raw.empty === undefined && children === undefined;
}

function showEmpty(
  raw: UiRecordSummaryProps,
  primary: readonly UiRecordSummaryItem[],
  technical: readonly UiRecordSummaryItem[],
): boolean {
  return !primary.length && !technical.length && raw.empty !== undefined;
}

function TechnicalSection({
  context,
  raw,
  items,
  variant,
  hasFieldHeading,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiRecordSummaryProps;
  readonly items: readonly UiRecordSummaryItem[];
  readonly variant: "default" | "compact" | "rows";
  readonly hasFieldHeading: boolean;
}): ReactElement | null {
  if (!items.length) return null;
  const Disclosure = context.component<UiDisclosureProps>("ui.disclosure");
  const label = str(raw.technicalLabel) ?? t("technical-properties");
  return (
    <div data-region="technical-properties" data-testid="record-summary-technical">
      <Disclosure
        label={label}
        {...(raw.technicalDefaultOpen === undefined ? {} : { defaultOpen: raw.technicalDefaultOpen })}
      >
        <SummaryList context={context} items={items} variant={variant} hasFieldHeading={hasFieldHeading} />
      </Disclosure>
    </div>
  );
}

function EmptySummary({ raw }: { readonly raw: UiRecordSummaryProps }): ReactElement {
  return <p className="m-0 text-small text-muted">{raw.empty as ReactNode}</p>;
}

function resolveRaw(
  props: UiRecordSummaryProps | undefined,
  context: UiReactComponentProps<UiRecordSummaryProps>["context"],
): UiRecordSummaryProps {
  return (props ?? context.props ?? {}) as UiRecordSummaryProps;
}

function hasFieldHeading(context: UiComponentContext): boolean {
  return context.hasReactComponent?.("ui.field-heading") === true;
}

function summaryTestId(raw: UiRecordSummaryProps): string {
  return str(raw.testId) ?? str(raw["data-testid"]) ?? "record-summary";
}

function SummaryTail({
  raw,
  primary,
  technical,
  children,
}: {
  readonly raw: UiRecordSummaryProps;
  readonly primary: readonly UiRecordSummaryItem[];
  readonly technical: readonly UiRecordSummaryItem[];
  readonly children: ReactNode;
}): ReactElement {
  return (
    <>
      {showEmpty(raw, primary, technical) ? <EmptySummary raw={raw} /> : null}
      {children !== undefined ? <div className="min-w-0">{children}</div> : null}
    </>
  );
}

export default function RecordSummaryPlugin({
  context,
  props,
}: UiReactComponentProps<UiRecordSummaryProps>): ReactElement | null {
  const raw = resolveRaw(props, context);
  const { primary, technical } = splitItems(raw);
  const children = raw.children as ReactNode;
  if (onlyChildren(raw, primary, technical, children)) return <>{children}</>;
  if (noRecords(raw, primary, technical, children)) return null;
  const variant = raw.variant ?? "default";
  return (
    <div data-testid={summaryTestId(raw)} className={cn("ui-record-summary flex flex-col gap-2", raw.className)}>
      <PrimarySection
        context={context}
        raw={raw}
        items={primary}
        variant={variant}
        hasFieldHeading={hasFieldHeading(context)}
      />
      <TechnicalSection
        context={context}
        raw={raw}
        items={technical}
        variant={variant}
        hasFieldHeading={hasFieldHeading(context)}
      />
      <SummaryTail raw={raw} primary={primary} technical={technical} children={children} />
    </div>
  );
}
