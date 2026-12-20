import { useMemo, useState, type ReactElement, type SyntheticEvent } from "react";
import type { UiComponentContext, UiComponentNode } from "@madarch/contract-ui";
import { Button, ChoiceMenu, Form, Input, Paragraph, Stack, type ChoiceMenuOption } from "@madarch/ui-primitives";

import { CardSlot } from "./slot-host.tsx";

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
  const [name, setName] = useState("Моё пространство");
  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    onRun(async () => {
      await context.invoke("workspace.create", { name: name.trim() || "Моё пространство" }, context.signal);
      context.reload?.();
    });
  };
  return (
    <Form onSubmit={submit}>
      <Stack gap={1}>
        <Input
          placeholder="Название пространства"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
          }}
        />
        <Button type="submit" variant="default" size="default" fit disabled={busy} disabledReason="Выполняется">
          С нуля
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
        title: "С нуля",
        description: "Пустое пространство без преднастроенных сущностей.",
        content: <BlankForm busy={busy} onRun={onRun} context={context} />,
      },
    }),
    [busy, onRun, context],
  );
  return <CardSlot context={context} node={node} />;
}

function TemplateForm({
  templates,
  busy,
  onRun,
  context,
}: CardBase & { readonly templates: readonly TemplateSummary[] }) {
  const [templateId, setTemplateId] = useState(() => templates[0]?.id ?? "");
  const [name, setName] = useState(() => templates[0]?.title ?? "Рабочее пространство");
  const options: ChoiceMenuOption[] = templates.map((t) => ({
    value: t.id,
    label: t.description ? `${t.title} — ${t.description}` : t.title,
  }));
  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    onRun(async () => {
      const payload = { name: name.trim() || "Рабочее пространство", template: templateId };
      await context.invoke("workspace.create", payload, context.signal);
      context.reload?.();
    });
  };
  return (
    <Form onSubmit={submit}>
      <Stack gap={1}>
        <ChoiceMenu label="Шаблон" value={templateId} options={options} onChange={setTemplateId} className="w-full" />
        <Input
          placeholder="Название пространства"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
          }}
        />
        <Button type="submit" variant="default" size="default" fit disabled={busy} disabledReason="Выполняется">
          Создать по шаблону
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
        title: "По шаблону",
        content: props.templates.length ? (
          <TemplateForm {...props} />
        ) : (
          <Paragraph className="text-small text-muted">Шаблоны пока не найдены.</Paragraph>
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
      disabledReason="Выполняется"
      onClick={() => {
        onRun(async () => {
          await context.invoke("workspace.open", { workspaceId: ws.id }, context.signal);
          context.reload?.();
        });
      }}
    >
      {`Открыть: ${ws.name}`}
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
        title: "Открыть существующее",
        content: !workspaces.length ? (
          <Paragraph className="text-small text-muted">Сохранённых пространств пока нет.</Paragraph>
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
