import type { ReactElement } from "react";
import type { UiBadgeProps, UiComponentContext } from "@madarch/contract-ui";
import { ownerFieldLabel, t, type FieldOwner } from "./messages.ts";
import type { GlossarySchema } from "./model.ts";

const PROP_CLS =
  "grid grid-cols-[165px_minmax(0,1fr)] gap-[15px] border-b border-[var(--border-subtle)] py-[11px] max-[740px]:grid-cols-1 max-[740px]:gap-1";

type TypeProps = {
  readonly context: UiComponentContext;
  readonly schema: GlossarySchema | null;
  readonly descriptor?: FieldOwner | undefined;
};

function FieldsBlock({
  fields,
  descriptor,
}: Omit<TypeProps, "context" | "schema"> & { readonly fields?: GlossarySchema["fields"] }): ReactElement {
  if (!fields?.length) return <p className="m-0 text-[var(--fs-small)] text-muted">{t("no-fields")}</p>;
  return (
    <div>
      {fields.map(([name, kind]) => (
        <div key={name} className={PROP_CLS}>
          <span className="text-[var(--fs-body)] text-ink">{ownerFieldLabel(name, descriptor)}</span>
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
  readonly relations?: GlossarySchema["relations"];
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

const H2 = "mb-2 mt-0 text-[var(--fs-h2)] font-semibold text-ink [font-family:var(--font-serif)]";
export function GlossaryTypeView({ context, schema, descriptor }: TypeProps): ReactElement {
  return (
    <div className="grid grid-cols-1 items-start gap-[38px] pt-2 min-[741px]:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
      <section className="min-w-0">
        <p className="mb-4 mt-0 text-[var(--fs-body)] text-secondary">{t("type-about")}</p>
        <h2 className={H2}>{t("properties")}</h2>
        <FieldsBlock {...(schema?.fields ? { fields: schema.fields } : {})} descriptor={descriptor} />
      </section>
      <section className="min-w-0">
        <h2 className={H2}>{t("type-relations")}</h2>
        <RelationsBlock context={context} {...(schema?.relations ? { relations: schema.relations } : {})} />
      </section>
    </div>
  );
}
