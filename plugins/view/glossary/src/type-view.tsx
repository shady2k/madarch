import type { ReactElement } from "react";
import type { UiBadgeProps, UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import type { GlossarySchema } from "./model.ts";

const FIELD_LABELS = new Map<string, () => string>([
  ["identifier", () => t("field-identifier")],
  ["name", () => t("field-name")],
  ["definition", () => t("field-definition")],
  ["status", () => t("field-status")],
  ["synonyms", () => t("field-synonyms")],
  ["context", () => t("field-context")],
  ["ambiguous", () => t("field-ambiguous")],
]);
const PROP_CLS =
  "grid grid-cols-[165px_minmax(0,1fr)] gap-[15px] border-b border-[var(--border-subtle)] py-[11px] max-[740px]:grid-cols-1 max-[740px]:gap-1";

function FieldsBlock({ fields }: { readonly fields: GlossarySchema["fields"] | undefined }): ReactElement {
  if (!fields?.length) return <p className="m-0 text-[var(--fs-small)] text-muted">{t("no-fields")}</p>;
  return (
    <div>
      {fields.map(([name, kind]) => (
        <div key={name} className={PROP_CLS}>
          <span className="text-[var(--fs-body)] text-ink">{FIELD_LABELS.get(name)?.() ?? name}</span>
          <span className="text-[var(--fs-small)] text-secondary [font-family:var(--font-mono)]">{kind}</span>
        </div>
      ))}
    </div>
  );
}

function RelationsBlock({
  context,
  relations,
}: {
  readonly context: UiComponentContext;
  readonly relations: GlossarySchema["relations"] | undefined;
}): ReactElement {
  const Badge = context.component<UiBadgeProps>("ui.badge");
  if (!relations?.length) return <p className="m-0 text-[var(--fs-small)] text-muted">{t("no-relations")}</p>;
  return (
    <div className="flex flex-wrap gap-2">
      {relations.map((rel) => (
        <Badge key={rel} variant="outline">
          {rel}
        </Badge>
      ))}
    </div>
  );
}

export function GlossaryTypeView({
  context,
  schema,
}: {
  readonly context: UiComponentContext;
  readonly schema: GlossarySchema | null;
}): ReactElement {
  return (
    <div className="grid grid-cols-1 items-start gap-[38px] pt-2 min-[741px]:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
      <section className="min-w-0">
        <p className="mb-4 mt-0 text-[var(--fs-body)] text-secondary">{t("type-about")}</p>
        <h2 className="mb-2 mt-0 text-[var(--fs-h2)] font-semibold text-ink [font-family:var(--font-serif)]">
          {t("properties")}
        </h2>
        <FieldsBlock fields={schema?.fields} />
      </section>
      <section className="min-w-0">
        <h2 className="mb-2 mt-0 text-[var(--fs-h2)] font-semibold text-ink [font-family:var(--font-serif)]">
          {t("type-relations")}
        </h2>
        <RelationsBlock context={context} relations={schema?.relations} />
      </section>
    </div>
  );
}
