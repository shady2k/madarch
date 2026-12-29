import type { ReactElement } from "react";
import type { UiComponentContext, UiPageHeaderProps } from "@madarch/contract-ui";
import { LanguageControls } from "./language-controls.tsx";
import { SUBSECTION_CLS } from "./layout.ts";
import { t } from "./messages.ts";
import { templateDisplayName, type TemplateInfo, type WorkspaceInfo } from "./model.ts";
import { TemplateEditor } from "./template-editor.tsx";

const ROW_CLS =
  "grid grid-cols-[92px_minmax(0,1fr)] gap-1.5 border-b border-[var(--border-subtle)] py-3 min-[901px]:grid-cols-[165px_minmax(0,1fr)] min-[901px]:gap-4";

function DetailRow({ label, value }: { readonly label: string; readonly value: string }): ReactElement {
  return (
    <div className={ROW_CLS}>
      <span className="text-small text-secondary">{label}</span>
      <span className="text-body text-ink">{value}</span>
    </div>
  );
}

function workspaceFlags(context: UiComponentContext, ws: WorkspaceInfo | null, tpl: TemplateInfo | null) {
  const has = (op: string) => context.operations.some(({ name }) => name === op);
  return {
    canEditLang: Boolean(ws) && has("workspace.update-settings"),
    canEditTemplate: Boolean(tpl?.applied) && has("template.configure"),
  };
}

type SectionProps = {
  readonly context: UiComponentContext;
  readonly workspace: WorkspaceInfo | null;
  readonly template: TemplateInfo | null;
  readonly onSaved: () => void;
  readonly headingId: string;
};

function WorkspaceLanguages({
  p,
  canEdit,
}: {
  readonly p: SectionProps;
  readonly canEdit: boolean;
}): ReactElement | null {
  if (!p.workspace) return null;
  const PageHeader = p.context.component<UiPageHeaderProps>("ui.page-header");
  const { id, contentLanguage, translationLanguages } = p.workspace;
  const props = { context: p.context, canEdit, onSaved: p.onSaved };
  return (
    <section className={SUBSECTION_CLS}>
      <PageHeader variant="section" title={t("languages")} />
      <LanguageControls
        key={JSON.stringify([id, "single", contentLanguage])}
        mode="single"
        saved={contentLanguage}
        {...props}
      />
      <LanguageControls
        key={JSON.stringify([id, "list", translationLanguages])}
        mode="list"
        saved={translationLanguages.join(", ")}
        {...props}
      />
      <LanguageControls
        key={JSON.stringify([id, "zone", p.workspace.timeZone])}
        mode="zone"
        saved={p.workspace.timeZone}
        {...props}
      />
    </section>
  );
}

export function WorkspaceSection(p: SectionProps): ReactElement {
  const PageHeader = p.context.component<UiPageHeaderProps>("ui.page-header");
  const f = workspaceFlags(p.context, p.workspace, p.template);
  return (
    <>
      <section className="min-w-0">
        <PageHeader id={p.headingId} title={t("space")} description={t("admin-scope")} className="mb-2.5" />
        {!p.workspace ? <p className="text-small text-muted">{t("workspace-unavailable")}</p> : null}
        <DetailRow label={t("name")} value={p.workspace?.name ?? "—"} />
        <DetailRow label={t("template")} value={templateDisplayName(p.workspace?.template, p.template)} />
        {!f.canEditLang ? <p className="mb-0 mt-2 text-small text-secondary">{t("admin-readonly")}</p> : null}
        {f.canEditTemplate && p.template ? (
          <TemplateEditor context={p.context} template={p.template} onSaved={p.onSaved} />
        ) : null}
      </section>
      <WorkspaceLanguages p={p} canEdit={f.canEditLang} />
    </>
  );
}
