import { useState, type ReactElement } from "react";
import {
  provenanceProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiObjectBinding,
  type UiBadgeProps,
  type UiObjectModel,
  type UiPageHeaderProps,
} from "@madarch/contract-ui";
import { AroundRelations } from "./around.tsx";
import { EmbeddedRelationsEditor, ObjectEditPanel, TitleActions, type ObjectEditActions } from "./edit-actions.tsx";
import { EmbedItemView } from "./embed-view.tsx";
import { FormatValue, safeText } from "./format-value.tsx";
import { fieldLabel, t } from "./messages.ts";

export { FormatValue };

const HEADING_CLS = "m-0 text-h2 font-semibold leading-[var(--fs-h2-line)] text-ink [font-family:var(--font-serif)]";

interface RegionBaseProps {
  readonly context: UiComponentContext;
  readonly model: UiObjectModel;
  readonly binding: UiObjectBinding;
  readonly actions?: ObjectEditActions;
}

const BADGE_SPEC = {
  fresh: { variant: "neutral", key: "translation-active" },
  stale: { variant: "attention", key: "translation-stale" },
  missing: { variant: "outline", key: "translation-missing" },
  disabled: { variant: "outline", key: "translation-original" },
} as const;

function renderTranslationBadge(context: UiComponentContext, actions?: ObjectEditActions): ReactElement | undefined {
  const tr = actions?.loaded.translation;
  if (!tr || tr.status === "none" || context.hasReactComponent?.("ui.badge") === false) return undefined;
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const spec = BADGE_SPEC[tr.status];
  const lang = tr.status === "fresh" ? (tr.targetLang ?? "") : tr.contentLanguage;
  return <Badge variant={spec.variant}>{t(spec.key, { lang })}</Badge>;
}

function renderHeaderBadge(context: UiComponentContext, actions?: ObjectEditActions): ReactElement | undefined {
  const prov = actions ? provenanceProps(actions.loaded.rawEntity) : undefined;
  const trBadge = renderTranslationBadge(context, actions);
  if (!prov) return trBadge;
  const Provenance = context.component("ui.provenance-badge");
  if (!trBadge) return <Provenance {...prov} />;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Provenance {...prov} />
      {trBadge}
    </div>
  );
}

export function TitleRegion({ context, model, binding, actions }: RegionBaseProps): ReactElement {
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const Breadcrumb = context.component("ui.breadcrumb");
  const badge = renderHeaderBadge(context, actions);
  const crumbs = [{ label: t("home"), href: "#" }, { label: binding.collection.label }];
  return (
    <div data-region="title">
      <PageHeader
        variant="entity"
        title={model.title}
        breadcrumbs={<Breadcrumb items={crumbs} />}
        {...(badge ? { badge } : {})}
        actions={<TitleActions context={context} {...(actions ? { actions } : {})} />}
      />
    </div>
  );
}

export function PropertiesRegion({
  context,
  model,
  binding,
  excludedFields,
  actions,
}: RegionBaseProps & { readonly excludedFields?: ReadonlySet<string> }): ReactElement {
  const primaryItems: { id: string; label: string; value: string }[] = [];
  const technicalItems: { id: string; label: string; value: string }[] = [];
  for (const [key, value] of Object.entries(model.properties)) {
    if (excludedFields?.has(key)) continue;
    const item = {
      id: key,
      label: fieldLabel(key, binding.owner, binding.collection.locales),
      value: safeText(value),
    };
    if (model.schema.fieldRules[key]?.technical === true) technicalItems.push(item);
    else primaryItems.push(item);
  }
  const editPanel = <ObjectEditPanel context={context} {...(actions ? { actions } : {})} />;
  if (!primaryItems.length && !technicalItems.length) {
    return <section data-region="properties">{editPanel}</section>;
  }
  const DefinitionList = context.component("ui.definition-list");
  const Disclosure = context.component<{ readonly label: string; readonly children?: ReactElement }>("ui.disclosure");
  const technicalSection = technicalItems.length ? (
    <div data-region="technical-properties">
      <Disclosure label={t("technical-properties")}>
        <DefinitionList items={technicalItems} />
      </Disclosure>
    </div>
  ) : null;
  return (
    <section data-region="properties" className="flex flex-col gap-2">
      {editPanel}
      {primaryItems.length ? (
        <>
          <h2 className={HEADING_CLS}>{t("properties")}</h2>
          <DefinitionList items={primaryItems} />
        </>
      ) : null}
      {technicalSection}
    </section>
  );
}

export function BodyRegion({ context, model, binding }: Omit<RegionBaseProps, "actions">): ReactElement {
  return (
    <section data-region="body" className="flex flex-col gap-3">
      {model.body.map((item) =>
        item.kind === "embed" ? (
          <EmbedItemView key={item.id} context={context} item={item} parentRef={model.ref} />
        ) : (
          <div key={item.id} data-body-item={item.id}>
            <FormatValue
              context={context}
              format={item.format}
              value={item.value}
              title={fieldLabel(item.id, binding.owner, binding.collection.locales)}
            />
          </div>
        ),
      )}
    </section>
  );
}

export function RelationsRegion({
  context,
  model,
  actions,
}: {
  readonly context: UiComponentContext;
  readonly model: UiObjectModel;
  readonly actions?: ObjectEditActions;
}): ReactElement | null {
  const [editorOpen, setEditorOpen] = useState(false);
  const hasAround = model.relations.length > 0;
  const hasEditor = Boolean(actions && context.hasReactComponent?.("ui.relations"));
  if (!hasAround && !hasEditor) return null;
  const Button = hasEditor ? context.component<UiButtonProps>("ui.button") : undefined;
  return (
    <section data-region="relations" className="flex flex-col gap-3">
      {hasAround ? <AroundRelations context={context} model={model} headingClass={HEADING_CLS} /> : null}
      {hasEditor && actions && Button ? (
        <div className="flex flex-col gap-2" data-region="relations-editor-toggle">
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-expanded={editorOpen}
              onClick={() => {
                setEditorOpen((open) => !open);
              }}
            >
              {editorOpen ? t("hide-relations-editor") : t("manage-relations")}
            </Button>
          </div>
          {editorOpen ? <EmbeddedRelationsEditor context={context} actions={actions} /> : null}
        </div>
      ) : null}
    </section>
  );
}
