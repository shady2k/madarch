import type { ReactElement } from "react";
import type {
  UiAlertProps,
  UiButtonProps,
  UiComponentContext,
  UiReactComponentProps,
  UiWorkspaceNavigationProps,
  UiWorkspaceNavigationStatus,
} from "@madarch/contract-ui";
import { PageEditor } from "./page-editor.tsx";
import { ViewEditor } from "./view-editor.tsx";
import { WorkspaceNavigationPreview } from "./preview.tsx";
import { t } from "./messages.ts";

interface EditorProps {
  readonly context: UiComponentContext;
  readonly input: UiWorkspaceNavigationProps;
}

function StatusAlert({
  context,
  status,
}: {
  readonly context: UiComponentContext;
  readonly status: UiWorkspaceNavigationStatus;
}): ReactElement {
  const Alert = context.component<UiAlertProps>("ui.alert");
  return <Alert variant={status.tone === "error" ? "problem" : "default"}>{status.message}</Alert>;
}

function NavigationActions({ context, input }: EditorProps): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  if (input.disabled) {
    return <p className="m-0 text-small text-secondary">{t("readonly")}</p>;
  }
  const busy = Boolean(input.saving);
  const idle = busy || input.dirty === false;
  return (
    <>
      <Button disabled={idle} onClick={input.onSave}>
        {input.saving ? t("saving") : t("save")}
      </Button>
      {input.onReset ? (
        <Button variant="outline" disabled={idle} onClick={input.onReset}>
          {t("reset")}
        </Button>
      ) : null}
    </>
  );
}

function WorkspaceNavigationEditor({ context, input }: EditorProps): ReactElement {
  const disabled = Boolean(input.disabled);
  const locked = disabled || Boolean(input.saving);
  const onChange = (next: UiWorkspaceNavigationProps["value"]): void => {
    if (!locked) input.onChange(next);
  };
  return (
    <div
      data-testid="workspace-navigation"
      className="grid min-w-0 gap-4 wide:grid-cols-[minmax(0,1.08fr)_minmax(320px,0.92fr)] wide:items-start"
    >
      <div className="flex min-w-0 flex-col gap-4">
        <PageEditor context={context} value={input.value} pages={input.pages} disabled={locked} onChange={onChange} />
        <ViewEditor context={context} value={input.value} views={input.views} disabled={locked} onChange={onChange} />
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <NavigationActions context={context} input={input} />
        </div>
        {input.status ? <StatusAlert context={context} status={input.status} /> : null}
      </div>
      <WorkspaceNavigationPreview
        context={context}
        value={input.value}
        pages={input.pages}
        views={input.views}
        pinnedViews={input.pinnedViews ?? []}
        {...(input.counts ? { counts: input.counts } : {})}
      />
    </div>
  );
}

export default function WorkspaceNavigation({
  context,
  props,
}: UiReactComponentProps<UiWorkspaceNavigationProps>): ReactElement | null {
  const input = (props ?? context.props) as UiWorkspaceNavigationProps | undefined;
  if (!input) return null;
  return <WorkspaceNavigationEditor context={context} input={input} />;
}
