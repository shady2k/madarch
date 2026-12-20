import { t } from "./messages.ts";
import { useMemo, useState, type ReactElement } from "react";
import type {
  UiButtonProps,
  UiChoiceMenuOption,
  UiChoiceMenuProps,
  UiComponentContext,
  UiComponentNode,
  UiFormProps,
  UiInputProps,
} from "@madarch/contract-ui";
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

function useCreateSubmit(c: UiComponentContext, onRun: CardBase["onRun"], payload: () => Record<string, unknown>) {
  return (event: { preventDefault: () => void }) => {
    event.preventDefault();
    onRun(async () => {
      await c.invoke("workspace.create", payload(), c.signal);
      c.reload?.();
    });
  };
}

function BlankForm({ busy, onRun, context }: CardBase): ReactElement {
  const [name, setName] = useState(t("my-workspace"));
  const Form = context.component<UiFormProps>("ui.form");
  const Input = context.component<UiInputProps>("ui.input");
  const Button = context.component<UiButtonProps>("ui.button");
  const submit = useCreateSubmit(context, onRun, () => ({ name: name.trim() || t("my-workspace") }));
  return (
    <Form onSubmit={submit}>
      <div className="flex flex-col gap-1">
        <Input
          placeholder={t("workspace-name")}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
          }}
        />
        <Button type="submit" variant="default" size="default" fit disabled={busy} disabledReason={t("working")}>
          {t("from-scratch")}
        </Button>
      </div>
    </Form>
  );
}

export function BlankWorkspaceCard(props: CardBase): ReactElement {
  const node = useMemo<UiComponentNode>(
    () => ({
      componentId: "ui.card",
      instanceId: "onboarding-blank",
      props: {
        title: t("from-scratch"),
        description: t("an-empty-workspace-with-no-preset-entities"),
        content: <BlankForm {...props} />,
      },
    }),
    [props],
  );
  return <CardSlot context={props.context} node={node} />;
}

const toOpts = (list: readonly TemplateSummary[]): UiChoiceMenuOption[] =>
  list.map((t) => ({ value: t.id, label: t.description ? `${t.title} — ${t.description}` : t.title }));

type TemplateProps = CardBase & { readonly templates: readonly TemplateSummary[] };

function TemplateForm({ templates, busy, onRun, context }: TemplateProps) {
  const [templateId, setTemplateId] = useState(() => templates[0]?.id ?? "");
  const [name, setName] = useState(() => templates[0]?.title ?? t("workspace"));
  const Form = context.component<UiFormProps>("ui.form");
  const ChoiceMenu = context.component<UiChoiceMenuProps>("ui.choice-menu");
  const Input = context.component<UiInputProps>("ui.input");
  const Button = context.component<UiButtonProps>("ui.button");
  const submit = useCreateSubmit(context, onRun, () => ({
    name: name.trim() || t("workspace"),
    template: templateId,
  }));
  return (
    <Form onSubmit={submit}>
      <div className="flex flex-col gap-1">
        <ChoiceMenu
          label={t("template")}
          value={templateId}
          options={toOpts(templates)}
          onChange={setTemplateId}
          className="w-full"
        />
        <Input
          placeholder={t("workspace-name")}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
          }}
        />
        <Button type="submit" variant="default" size="default" fit disabled={busy} disabledReason={t("working")}>
          {t("create-from-template")}
        </Button>
      </div>
    </Form>
  );
}

export function TemplateWorkspaceCard(props: TemplateProps): ReactElement {
  const content = props.templates.length ? (
    <TemplateForm {...props} />
  ) : (
    <p className="m-0 text-small text-muted">{t("no-templates-found")}</p>
  );
  const node = useMemo<UiComponentNode>(
    () => ({
      componentId: "ui.card",
      instanceId: "onboarding-template",
      props: { title: t("from-template"), content },
    }),
    [content],
  );
  return <CardSlot context={props.context} node={node} />;
}

function WorkspaceButton({ ws, busy, onRun, context }: CardBase & { readonly ws: WorkspaceSummary }): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const open = () => {
    onRun(async () => {
      await context.invoke("workspace.open", { workspaceId: ws.id }, context.signal);
      context.reload?.();
    });
  };
  return (
    <Button
      type="button"
      variant="outline"
      size="default"
      fit
      disabled={busy}
      disabledReason={t("working")}
      onClick={open}
    >
      {t("open-name", { name: ws.name })}
    </Button>
  );
}

export function ExistingWorkspacesCard(
  props: CardBase & { readonly workspaces: readonly WorkspaceSummary[] },
): ReactElement {
  const content = !props.workspaces.length ? (
    <p className="m-0 text-small text-muted">{t("no-saved-workspaces-yet")}</p>
  ) : (
    <div className="flex flex-col gap-1">
      {props.workspaces.map((ws) => (
        <WorkspaceButton key={ws.id} ws={ws} busy={props.busy} onRun={props.onRun} context={props.context} />
      ))}
    </div>
  );
  const node: UiComponentNode = {
    componentId: "ui.card",
    instanceId: "onboarding-existing",
    props: { title: t("open-existing-workspace"), content },
  };
  return <CardSlot context={props.context} node={node} />;
}
