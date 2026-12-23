import type { ReactElement } from "react";
import type { UiComponentContext } from "@madarch/contract-ui";
import { LanguageControls } from "./language-controls.tsx";
import { t } from "./messages.ts";
import { templateDisplayName, type TemplateInfo, type WorkspaceInfo } from "./model.ts";
import { TemplateEditor } from "./template-editor.tsx";

const ROW_CLS =
  "grid grid-cols-[92px_minmax(0,1fr)] gap-1.5 border-b border-[var(--border-subtle)] py-3 min-[901px]:grid-cols-[165px_minmax(0,1fr)] min-[901px]:gap-4";

function DetailRow({ label, value }: { readonly label: string; readonly value: string }): ReactElement {
  return (
    <div className={ROW_CLS}>
      <span className="text-[var(--fs-small)] text-secondary">{label}</span>
      <span className="text-[var(--fs-body)] text-ink">{value}</span>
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

function WorkspaceLanguages({
  workspace,
  ...props
}: {
  readonly workspace: WorkspaceInfo | null;
  readonly context: UiComponentContext;
  readonly canEdit: boolean;
  readonly onSaved: () => void;
}): ReactElement | null {
  if (!workspace) return null;
  const { id, contentLanguage, translationLanguages } = workspace;
  return (
    <>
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
    </>
  );
}

export function WorkspaceSection(p: {
  readonly context: UiComponentContext;
  readonly workspace: WorkspaceInfo | null;
  readonly template: TemplateInfo | null;
  readonly onSaved: () => void;
}): ReactElement {
  const f = workspaceFlags(p.context, p.workspace, p.template);
  return (
    <section className="min-w-0">
      <h2 className="m-0 text-[var(--fs-h2)] font-semibold text-ink [font-family:var(--font-serif)]">{t("space")}</h2>
      <p className="mb-2.5 mt-1 text-[var(--fs-body)] text-secondary">{t("admin-scope")}</p>
      {!p.workspace ? <p className="text-[var(--fs-small)] text-muted">{t("workspace-unavailable")}</p> : null}
      <DetailRow label={t("name")} value={p.workspace?.name ?? "—"} />
      <DetailRow label={t("template")} value={templateDisplayName(p.workspace?.template, p.template)} />
      <WorkspaceLanguages workspace={p.workspace} context={p.context} canEdit={f.canEditLang} onSaved={p.onSaved} />
      {!f.canEditLang ? <p className="mb-0 mt-2 text-[var(--fs-small)] text-secondary">{t("admin-readonly")}</p> : null}
      {f.canEditTemplate && p.template ? (
        <TemplateEditor context={p.context} template={p.template} onSaved={p.onSaved} />
      ) : null}
    </section>
  );
}
