import { t } from "./messages.ts";
import { useState, type ReactElement } from "react";
import type {
  UiAlertProps,
  UiComponentContext,
  UiPageHeaderProps,
  UiPageLoadingProps,
  UiReactComponentProps,
} from "@madarch/contract-ui";
import {
  BlankWorkspaceCard,
  ExistingWorkspacesCard,
  TemplateWorkspaceCard,
  type TemplateSummary,
  type WorkspaceSummary,
} from "./cards.tsx";
import { hasTemplateSources, useOnboardingData, type OnboardingData } from "./data.ts";
import { goHash } from "./hash.ts";
import { OnboardingCard } from "./shell.tsx";
import { SourceStep } from "./source-step.tsx";

function useRunAction() {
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
  return { busy, error, runAction };
}

function createdHandler(context: UiComponentContext, data: OnboardingData) {
  return (workspace: Record<string, unknown>) => {
    const template = typeof workspace.template === "string" ? workspace.template : undefined;
    if (hasTemplateSources(data, template)) goHash("#onboarding");
    context.reload?.();
  };
}

type CreationProps = {
  readonly context: UiComponentContext;
  readonly busy: boolean;
  readonly error: string | null;
  readonly runAction: (fn: () => Promise<void>) => void;
  readonly created: (workspace: Record<string, unknown>) => void;
  readonly templates: readonly TemplateSummary[];
  readonly workspaces: readonly WorkspaceSummary[];
};

function CreationView({ context, busy, error, runAction, created, templates, workspaces }: CreationProps) {
  const Alert = context.component<UiAlertProps>("ui.alert");
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  return (
    <div className="ui-onboarding-view">
      <OnboardingCard context={context} wide>
        <PageHeader title={t("how-would-you-like-to-start")} />
        {error ? <Alert variant="problem">{error}</Alert> : null}
        <div className="flex flex-col gap-3">
          <PageHeader variant="section" title={t("create-a-workspace")} />
          <TemplateWorkspaceCard
            templates={templates}
            busy={busy}
            onRun={runAction}
            onCreated={created}
            context={context}
          />
          <BlankWorkspaceCard busy={busy} onRun={runAction} onCreated={created} context={context} />
        </div>
        <ExistingWorkspacesCard workspaces={workspaces} busy={busy} onRun={runAction} context={context} />
      </OnboardingCard>
    </div>
  );
}

export default function OnboardingView({ context }: UiReactComponentProps): ReactElement {
  const data = useOnboardingData(context);
  const { busy, error, runAction } = useRunAction();
  if (data === null) {
    const PageLoading = context.component<UiPageLoadingProps>("ui.page-loading");
    return <PageLoading label={t("loading")} variant="strip" />;
  }
  if (data.current && context.route?.[0] === "onboarding" && hasTemplateSources(data, data.current.template)) {
    return (
      <div className="ui-onboarding-view">
        <SourceStep context={context} workspaceName={data.current.name} />
      </div>
    );
  }
  return (
    <CreationView
      context={context}
      busy={busy}
      error={error}
      runAction={runAction}
      created={createdHandler(context, data)}
      templates={data.templates}
      workspaces={data.workspaces}
    />
  );
}
