import type { ReactElement } from "react";
import type { UiReactComponentProps, UiWorkspaceNavigationPageOption, WorkspaceNavigation } from "@madarch/contract-ui";
import { availablePages, movePage, orderedPages, togglePage } from "./model.ts";
import { t } from "./messages.ts";
import { EditorCard, OptionList, OptionRow } from "./option-row.tsx";

type Context = UiReactComponentProps["context"];

interface PageEditorProps {
  readonly context: Context;
  readonly value: WorkspaceNavigation;
  readonly pages: readonly UiWorkspaceNavigationPageOption[];
  readonly disabled: boolean;
  readonly onChange: (next: WorkspaceNavigation) => void;
}

interface SelectedPageRowProps extends PageEditorProps {
  readonly page: UiWorkspaceNavigationPageOption;
  readonly index: number;
  readonly count: number;
  readonly known: ReadonlySet<string>;
}

function SelectedPageRow(props: SelectedPageRowProps): ReactElement {
  const { context, value, page, index, count, known, disabled, onChange } = props;
  return (
    <OptionRow
      context={context}
      icon={page.icon ?? "file-text"}
      label={page.label}
      selected
      disabled={disabled}
      onToggle={() => {
        onChange(togglePage(value, page.id));
      }}
      onUp={() => {
        onChange(movePage(value, page.id, -1, known));
      }}
      onDown={() => {
        onChange(movePage(value, page.id, 1, known));
      }}
      upDisabled={index === 0}
      downDisabled={index === count - 1}
    />
  );
}

function AvailablePageRow(props: PageEditorProps & { readonly page: UiWorkspaceNavigationPageOption }): ReactElement {
  const { context, value, page, disabled, onChange } = props;
  return (
    <OptionRow
      context={context}
      icon={page.icon ?? "file-text"}
      label={page.label}
      selected={false}
      disabled={disabled}
      onToggle={() => {
        onChange(togglePage(value, page.id));
      }}
    />
  );
}

export function PageEditor({ context, value, pages, disabled, onChange }: PageEditorProps): ReactElement {
  const selected = orderedPages(pages, value);
  const available = availablePages(pages, value);
  const known = new Set(pages.map((page) => page.id));
  const list = { context, value, pages, disabled, onChange };
  return (
    <EditorCard
      context={context}
      title={t("editor-pages-title")}
      description={t("editor-pages-description")}
      selected={selected.length}
      total={pages.length}
    >
      <OptionList empty={pages.length === 0}>
        {selected.map((page, index) => (
          <SelectedPageRow key={page.id} {...list} page={page} index={index} count={selected.length} known={known} />
        ))}
        {available.map((page) => (
          <AvailablePageRow key={page.id} {...list} page={page} />
        ))}
      </OptionList>
    </EditorCard>
  );
}
