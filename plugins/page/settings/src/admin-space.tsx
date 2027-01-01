import {
  templateConfigureOperation,
  workspaceRenameOperation,
  workspaceUpdateSettingsOperation,
} from "@madarch/contract-workspace-state";
import { useState, type ReactElement } from "react";
import {
  type UiButtonProps,
  type UiComponentContext,
  type UiFormProps,
  type UiInputProps,
  type UiPageHeaderProps,
} from "@madarch/contract-ui";
import { LanguageControls } from "./language-controls.tsx";
import { SUBSECTION_CLS } from "./layout.ts";
import { t } from "./messages.ts";
import { templateDisplayName, type TemplateInfo, type WorkspaceInfo } from "./model.ts";
import { TemplateEditor } from "./template-editor.tsx";
import { WorkspaceListSection } from "./workspace-list.tsx";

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

function useActiveRename(
  context: UiComponentContext,
  workspace: WorkspaceInfo,
  canRename: boolean,
  onSaved: () => void,
) {
  const [draft, setDraft] = useState(workspace.name);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState("");
  const dirty = draft.trim() !== workspace.name;
  const save = async () => {
    const trimmed = draft.trim();
    if (!trimmed) {
      setStatus(t("workspace-name-required"));
      return;
    }
    if (!canRename || saving || !dirty) return;
    setSaving(true);
    const out = await workspaceRenameOperation
      .call(
        { invoke: (name, input) => context.invoke(name, input, context.signal) },
        { workspaceId: workspace.id, name: trimmed },
      )
      .catch(() => false);
    setSaving(false);
    setStatus(out ? t("workspace-name-saved") : t("workspace-name-save-failed"));
    if (out) onSaved();
  };
  return { draft, setDraft, saving, status, setStatus, dirty, save };
}

const RenameStatus = ({ status }: { readonly status: string }): ReactElement | null =>
  status ? (
    <p role="status" className="m-0 text-small text-secondary">
      {status}
    </p>
  ) : null;

function ActiveNameForm(p: { context: UiComponentContext; state: ReturnType<typeof useActiveRename> }): ReactElement {
  const Input = p.context.component<UiInputProps>("ui.input");
  const Button = p.context.component<UiButtonProps>("ui.button");
  const Form = p.context.component<UiFormProps>("ui.form");
  const { state: s } = p;
  return (
    <Form
      className="flex min-w-0 flex-col gap-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        void s.save();
      }}
    >
      <div className="flex flex-nowrap items-center gap-2">
        <Input
          value={s.draft}
          disabled={s.saving}
          aria-label={t("name")}
          data-testid="active-workspace-name-input"
          className="min-w-0 flex-1"
          onChange={(e) => {
            s.setDraft(e.target.value);
          }}
        />
        <Button
          type="submit"
          size="sm"
          className="shrink-0"
          disabled={s.saving || !s.dirty || !s.draft.trim()}
          data-testid="active-workspace-name-save"
        >
          {t("save")}
        </Button>
      </div>
      <RenameStatus status={s.status} />
    </Form>
  );
}

function ActiveNameRow(p: {
  context: UiComponentContext;
  workspace: WorkspaceInfo;
  canRename: boolean;
  onSaved: () => void;
}): ReactElement {
  const s = useActiveRename(p.context, p.workspace, p.canRename, p.onSaved);
  if (!p.canRename) return <DetailRow label={t("name")} value={p.workspace.name} />;
  return (
    <div className={ROW_CLS}>
      <span className="self-center text-small text-secondary">{t("name")}</span>
      <ActiveNameForm context={p.context} state={s} />
    </div>
  );
}

function workspaceFlags(context: UiComponentContext, ws: WorkspaceInfo | null, tpl: TemplateInfo | null) {
  const has = (op: string) => context.operations.some(({ name }) => name === op);
  return {
    canEditLang: Boolean(ws) && has(workspaceUpdateSettingsOperation.name),
    canRename: Boolean(ws) && has(workspaceRenameOperation.name),
    canEditTemplate: Boolean(tpl?.applied) && has(templateConfigureOperation.name),
  };
}

type SectionProps = {
  readonly context: UiComponentContext;
  readonly workspace: WorkspaceInfo | null;
  readonly workspaces: readonly WorkspaceInfo[];
  readonly activeWorkspaceId: string | null;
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
  const { id, contentLanguage, translationLanguages, timeZone } = p.workspace;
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
      <LanguageControls key={JSON.stringify([id, "zone", timeZone])} mode="zone" saved={timeZone} {...props} />
    </section>
  );
}

function ActiveNameCell(p: SectionProps, canRename: boolean): ReactElement {
  if (!p.workspace) return <DetailRow label={t("name")} value="—" />;
  return (
    <ActiveNameRow
      key={JSON.stringify([p.workspace.id, p.workspace.name])}
      context={p.context}
      workspace={p.workspace}
      canRename={canRename}
      onSaved={p.onSaved}
    />
  );
}

function renderTemplateEditor(p: SectionProps, canEdit: boolean): ReactElement | null {
  return canEdit && p.template ? (
    <TemplateEditor context={p.context} template={p.template} onSaved={p.onSaved} />
  ) : null;
}

export function WorkspaceSection(p: SectionProps): ReactElement {
  const PageHeader = p.context.component<UiPageHeaderProps>("ui.page-header");
  const f = workspaceFlags(p.context, p.workspace, p.template);
  const activeId = p.activeWorkspaceId ?? p.workspace?.id ?? null;
  return (
    <>
      <section className="min-w-0">
        <PageHeader id={p.headingId} title={t("space")} description={t("admin-scope")} className="mb-2.5" />
        {!p.workspace ? <p className="text-small text-muted">{t("workspace-unavailable")}</p> : null}
        {ActiveNameCell(p, f.canRename)}
        <DetailRow label={t("template")} value={templateDisplayName(p.workspace?.template, p.template)} />
        {!f.canEditLang ? <p className="mb-0 mt-2 text-small text-secondary">{t("admin-readonly")}</p> : null}
        {renderTemplateEditor(p, f.canEditTemplate)}
      </section>
      <WorkspaceLanguages p={p} canEdit={f.canEditLang} />
      <WorkspaceListSection
        context={p.context}
        workspaces={p.workspaces}
        activeWorkspaceId={activeId}
        onSaved={p.onSaved}
      />
    </>
  );
}
