import type { ReactElement } from "react";
import {
  record,
  type UiButtonProps,
  type UiComponentContext,
  type UiDisclosureProps,
  type UiObjectModel,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

export interface FragmentAddress {
  readonly field: string;
  readonly step?: string;
}

const isAbsent = (value: unknown) => value === undefined || value === null;

function matches(raw: unknown, address?: FragmentAddress): boolean {
  const row = record(raw);
  if (!row) return false;
  const statement = record(row.statement);
  if (!statement) return false;
  const field = statement.fragmentField;
  const step = statement.fragmentStepId ?? undefined;
  return address
    ? (field ?? row.blockId) === address.field && step === address.step
    : isAbsent(field) && step === undefined;
}

function sourceLabel(ground: unknown): string | undefined {
  const evidence = record(record(ground)?.evidence);
  if (typeof evidence?.path !== "string") return undefined;
  if (typeof evidence.lineStart !== "number") return evidence.path;
  const start = `${evidence.path}:${String(evidence.lineStart)}`;
  return typeof evidence.lineEnd === "number" && evidence.lineEnd !== evidence.lineStart
    ? `${start}–${String(evidence.lineEnd)}`
    : start;
}

export function fragmentSources(rows: readonly unknown[], address?: FragmentAddress): string[] {
  const sources = new Set<string>();
  for (const row of rows) {
    if (!matches(row, address)) continue;
    const grounds = record(row)?.grounds;
    if (!Array.isArray(grounds)) continue;
    for (const ground of grounds as readonly unknown[]) {
      const label = sourceLabel(ground);
      if (label) sources.add(label);
    }
  }
  return [...sources];
}

export function FragmentEvidence({
  context,
  sources,
}: {
  readonly context: UiComponentContext;
  readonly sources: readonly string[];
}): ReactElement {
  const Disclosure = context.component<UiDisclosureProps>("ui.disclosure");
  return (
    <Disclosure label={t("fragment-evidence")} defaultOpen>
      {sources.length ? (
        <ul>
          {sources.map((source) => (
            <li key={source}>{source}</li>
          ))}
        </ul>
      ) : (
        t("no-fragment-evidence")
      )}
    </Disclosure>
  );
}

export function FragmentInspector({
  context,
  model,
  address,
  onBack,
}: {
  readonly context: UiComponentContext;
  readonly model: UiObjectModel;
  readonly address: FragmentAddress;
  readonly onBack: () => void;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <section data-region="fragment-inspector">
      <Button variant="ghost" onClick={onBack}>
        ← {t("all-card-relations")}
      </Button>
      <FragmentEvidence context={context} sources={fragmentSources(model.fragmentStatements ?? [], address)} />
    </section>
  );
}
