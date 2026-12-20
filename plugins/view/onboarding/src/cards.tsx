import { t } from "./messages.ts";
import { useMemo, useState, type ReactElement, type SyntheticEvent } from "react";
import type { UiComponentContext, UiComponentNode } from "@madarch/contract-ui";
import { Button, ChoiceMenu, Form, Paragraph, Stack, type ChoiceMenuOption } from "@madarch/ui-primitives";

import { CardSlot } from "./slot-host.tsx";
import { WorkspaceNameInput } from "./workspace-name.tsx";

export interface WorkspaceSummary {
  readonly id: string;
  readonly name: string;
}
export interface TemplateSummary {
  readonly id: string;
  readonly title: string;
  readonly description: string;
}
interface CardBase {
  readonly busy: boolean;
  readonly onRun: (fn: () => Promise<void>) => void;
  readonly context: UiComponentContext;
}

function BlankForm({ busy, onRun, context }: CardBase): ReactElement {
  const [name, setName] = useState(t("my-workspace"));
  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    onRun(async () => {
      await context.invoke("workspace.create", { name: name.trim() || t("my-workspace") }, context.signal);
      context.reload?.();
    });
  };
  return (
    <Form onSubmit={submit}>
      <Stack gap={1}>
        <WorkspaceNameInput name={name} setName={setName} />
        <Button type="submit" variant="default" size="default" fit disabled={busy} disabledReason={t("working")}>
          {t("from-scratch")}
        </Button>
      </Stack>
    </Form>
  );
}

export function BlankWorkspaceCard({ busy, onRun, context }: CardBase): ReactElement {
  const node = useMemo<UiComponentNode>(
    () => ({
      componentId: "ui.card",
      instanceId: "onboarding-blank",
      props: {
        title: t("from-scratch"),
        description: t("an-empty-workspace-with-no-preset-entities"),
        content: <BlankForm busy={busy} onRun={onRun} context={context} />,
      },
    }),
    [busy, onRun, context],
  );
  return <CardSlot context={context} node={node} />;
}

function templateOptions(templates: readonly TemplateSummary[]): ChoiceMenuOption[] {
  return templates.map((t) => ({
    value: t.id,
    label: t.description ? `${t.title} — ${t.description}` : t.title,
  }));
}

function TemplateForm({
  templates,
  busy,
  onRun,
  context,
}: CardBase & { readonly templates: readonly TemplateSummary[] }) {
  const [templateId, setTemplateId] = useState(() => templates[0]?.id ?? "");
  const [name, setName] = useState(() => templates[0]?.title ?? t("workspace"));
  const options = templateOptions(templates);
  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    onRun(async () => {
      const payload = { name: name.trim() || t("workspace"), template: templateId };
      await context.invoke("workspace.create", payload, context.signal);
      context.reload?.();
    });
  };
  return (
    <Form onSubmit={submit}>
      <Stack gap={1}>
        <ChoiceMenu
          label={t("template")}
          value={templateId}
          options={options}
          onChange={setTemplateId}
          className="w-full"
        />
        <WorkspaceNameInput name={name} setName={setName} />
        <Button type="submit" variant="default" size="default" fit disabled={busy} disabledReason={t("working")}>
          {t("create-from-template")}
        </Button>
      </Stack>
    </Form>
  );
}

export function TemplateWorkspaceCard(
  props: CardBase & { readonly templates: readonly TemplateSummary[] },
): ReactElement {
  const node = useMemo<UiComponentNode>(
    () => ({
      componentId: "ui.card",
      instanceId: "onboarding-template",
      props: {
        title: t("from-template"),
        content: props.templates.length ? (
          <TemplateForm {...props} />
        ) : (
          <Paragraph className="text-small text-muted">{t("no-templates-found")}</Paragraph>
        ),
      },
    }),
    [props],
  );
  return <CardSlot context={props.context} node={node} />;
}

function WorkspaceButton({ ws, busy, onRun, context }: CardBase & { readonly ws: WorkspaceSummary }): ReactElement {
  return (
    <Button
      type="button"
      variant="outline"
      size="default"
      fit
      disabled={busy}
      disabledReason={t("working")}
      onClick={() => {
        onRun(async () => {
          await context.invoke("workspace.open", { workspaceId: ws.id }, context.signal);
          context.reload?.();
        });
      }}
    >
      {t("open-name", { name: ws.name })}
    </Button>
  );
}

export function ExistingWorkspacesCard({
  workspaces,
  busy,
  onRun,
  context,
}: CardBase & { readonly workspaces: readonly WorkspaceSummary[] }): ReactElement {
  const node = useMemo<UiComponentNode>(
    () => ({
      componentId: "ui.card",
      instanceId: "onboarding-existing",
      props: {
        title: t("open-existing-workspace"),
        content: !workspaces.length ? (
          <Paragraph className="text-small text-muted">{t("no-saved-workspaces-yet")}</Paragraph>
        ) : (
          <Stack gap={1}>
            {workspaces.map((ws) => (
              <WorkspaceButton key={ws.id} ws={ws} busy={busy} onRun={onRun} context={context} />
            ))}
          </Stack>
        ),
      },
    }),
    [workspaces, busy, onRun, context],
  );
  return <CardSlot context={context} node={node} />;
}
