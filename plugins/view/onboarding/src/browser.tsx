import { t } from "./messages.ts";
import { useEffect, useState, type ReactElement } from "react";
import {
  record,
  type UiAlertProps,
  type UiComponentContext,
  type UiPageHeaderProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import {
  BlankWorkspaceCard,
  ExistingWorkspacesCard,
  TemplateWorkspaceCard,
  type TemplateSummary,
  type WorkspaceSummary,
} from "./cards.tsx";

function asRecords(value: unknown, key: string): readonly Record<string, unknown>[] {
  const list = record(value)?.[key];
  return Array.isArray(list) ? list.map((item) => record(item)).filter((item) => item !== undefined) : [];
}

function toWorkspaces(value: unknown): readonly WorkspaceSummary[] {
  const items: readonly Partial<Record<keyof WorkspaceSummary, unknown>>[] = asRecords(value, "workspaces");
  return items.flatMap((item) =>
    typeof item.id === "string" && typeof item.name === "string" ? [{ id: item.id, name: item.name }] : [],
  );
}

function toTemplates(value: unknown): readonly TemplateSummary[] {
  const items: readonly Partial<Record<keyof TemplateSummary, unknown>>[] = asRecords(value, "templates");
  return items.flatMap((item) =>
    typeof item.id === "string"
      ? [
          {
            id: item.id,
            title: typeof item.title === "string" ? item.title : item.id,
            description: typeof item.description === "string" ? item.description : "",
          },
        ]
      : [],
  );
}

function useOnboardingData(context: UiComponentContext) {
  const [workspaces, setWorkspaces] = useState<readonly WorkspaceSummary[] | null>(null);
  const [templates, setTemplates] = useState<readonly TemplateSummary[]>([]);
  useEffect(() => {
    let active = true;
    void Promise.all([
      context.invoke("workspace.list", {}, context.signal).catch(() => ({ workspaces: [] })),
      context.invoke("marketplace.list", { kind: "templates" }, context.signal).catch(() => ({ templates: [] })),
    ]).then(([wsRes, catRes]) => {
      if (!active) return;
      setWorkspaces(toWorkspaces(wsRes));
      setTemplates(toTemplates(catRes));
    });
    return () => {
      active = false;
    };
  }, [context]);
  return { workspaces, templates };
}

export default function OnboardingView({ context }: UiReactComponentProps): ReactElement {
  const { workspaces, templates } = useOnboardingData(context);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const runAction = (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    void fn()
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : t("action-failed"));
      })
      .finally(() => {
        setBusy(false);
      });
  };
  if (workspaces === null) return <p className="m-0 text-small text-muted">{t("loading")}</p>;
  const Alert = context.component<UiAlertProps>("ui.alert");
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  return (
    <div className="ui-onboarding-view flex flex-col gap-4">
      <PageHeader title={t("how-would-you-like-to-start")} />
      {error ? <Alert variant="problem">{error}</Alert> : null}
      <div className="flex flex-col gap-3">
        <h2 className="m-0 text-h2 font-semibold leading-[var(--fs-h2-line)] text-ink [font-family:var(--font-serif)]">
          {t("create-a-workspace")}
        </h2>
        <BlankWorkspaceCard busy={busy} onRun={runAction} context={context} />
        <TemplateWorkspaceCard templates={templates} busy={busy} onRun={runAction} context={context} />
      </div>
      <ExistingWorkspacesCard workspaces={workspaces} busy={busy} onRun={runAction} context={context} />
    </div>
  );
}
