import type { ReactElement } from "react";
import type { UiReactComponentProps, UiWorkspaceNavigationViewOption, WorkspaceNavigation } from "@madarch/contract-ui";
import { availableViews, moveView, orderedViews, toggleView, viewKey } from "./model.ts";
import { t } from "./messages.ts";
import { EditorCard, OptionList, OptionRow } from "./option-row.tsx";

type Context = UiReactComponentProps["context"];

interface ViewEditorProps {
  readonly context: Context;
  readonly value: WorkspaceNavigation;
  readonly views: readonly UiWorkspaceNavigationViewOption[];
  readonly disabled: boolean;
  readonly onChange: (next: WorkspaceNavigation) => void;
}

function SelectedViewRow(
  props: ViewEditorProps & {
    readonly view: UiWorkspaceNavigationViewOption;
    readonly index: number;
    readonly count: number;
    readonly known: ReadonlySet<string>;
  },
): ReactElement {
  const { context, value, view, index, count, known, disabled, onChange } = props;
  const key = viewKey(view);
  return (
    <OptionRow
      context={context}
      icon="layout-grid"
      label={view.label}
      {...(view.group ? { group: view.group } : {})}
      selected
      disabled={disabled}
      onToggle={() => {
        onChange(toggleView(value, view));
      }}
      onUp={() => {
        onChange(moveView(value, key, -1, known));
      }}
      onDown={() => {
        onChange(moveView(value, key, 1, known));
      }}
      upDisabled={index === 0}
      downDisabled={index === count - 1}
    />
  );
}

function AvailableViewRow(props: ViewEditorProps & { readonly view: UiWorkspaceNavigationViewOption }): ReactElement {
  const { context, value, view, disabled, onChange } = props;
  return (
    <OptionRow
      context={context}
      icon="layout-grid"
      label={view.label}
      {...(view.group ? { group: view.group } : {})}
      selected={false}
      disabled={disabled}
      onToggle={() => {
        onChange(toggleView(value, view));
      }}
    />
  );
}

export function ViewEditor({ context, value, views, disabled, onChange }: ViewEditorProps): ReactElement {
  const selected = orderedViews(views, value);
  const available = availableViews(views, value);
  const known = new Set(views.map(viewKey));
  const list = { context, value, views, disabled, onChange };
  return (
    <EditorCard
      context={context}
      title={t("editor-views-title")}
      description={t("editor-views-description")}
      selected={selected.length}
      total={views.length}
    >
      <OptionList empty={views.length === 0}>
        {selected.map((view, index) => (
          <SelectedViewRow
            key={viewKey(view)}
            {...list}
            view={view}
            index={index}
            count={selected.length}
            known={known}
          />
        ))}
        {available.map((view) => (
          <AvailableViewRow key={viewKey(view)} {...list} view={view} />
        ))}
      </OptionList>
    </EditorCard>
  );
}
