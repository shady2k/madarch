import { useEffect, useState, type ReactElement } from "react";
import { record, type OnboardingPage } from "@madarch/contract-ui";
import { Alert, AlertDescription, PageHeader, PageTitle, Paragraph, SectionTitle, Stack } from "@madarch/ui-primitives";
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
  return asRecords(value, "workspaces").flatMap((item) =>
    typeof item.id === "string" && typeof item.name === "string" ? [{ id: item.id, name: item.name }] : [],
  );
}

function toTemplates(value: unknown): readonly TemplateSummary[] {
  return asRecords(value, "templates").flatMap((item) =>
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

function useOnboardingData(page: OnboardingPage) {
  const [workspaces, setWorkspaces] = useState<readonly WorkspaceSummary[] | null>(null);
  const [templates, setTemplates] = useState<readonly TemplateSummary[]>([]);
  useEffect(() => {
    let active = true;
    void Promise.all([
      page.invoke("workspace.list", {}, page.signal).catch(() => ({ workspaces: [] })),
      page.invoke("marketplace.list", { kind: "templates" }, page.signal).catch(() => ({ templates: [] })),
    ]).then(([wsRes, catRes]) => {
      if (!active) return;
      setWorkspaces(toWorkspaces(wsRes));
      setTemplates(toTemplates(catRes));
    });
    return () => {
      active = false;
    };
  }, [page]);
  return { workspaces, templates };
}

export default function OnboardingView({ page }: { readonly page: OnboardingPage }): ReactElement {
  const { workspaces, templates } = useOnboardingData(page);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const runAction = (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    void fn()
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : "Action failed.");
      })
      .finally(() => {
        setBusy(false);
      });
  };
  if (workspaces === null) return <Paragraph className="text-small text-muted">Загрузка…</Paragraph>;
  return (
    <Stack gap={4} className="ui-onboarding-view">
      <PageHeader>
        <PageTitle>С чего начнём?</PageTitle>
      </PageHeader>
      {error ? (
        <Alert variant="problem">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      <Stack gap={3}>
        <SectionTitle>Создать новое</SectionTitle>
        <BlankWorkspaceCard busy={busy} onRun={runAction} page={page} />
        <TemplateWorkspaceCard templates={templates} busy={busy} onRun={runAction} page={page} />
      </Stack>
      <ExistingWorkspacesCard workspaces={workspaces} busy={busy} onRun={runAction} page={page} />
    </Stack>
  );
}
