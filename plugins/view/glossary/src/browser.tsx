import { useCallback, useEffect, useState, type ReactElement } from "react";
import {
  hashHref,
  type UiButtonProps,
  type UiComponentContext,
  type UiPageHeaderProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { GlossaryDrawers } from "./drawers.tsx";
import { t } from "./messages.ts";
import { loadGlossary, loadGlossarySchema, type GlossarySchema, type GlossaryTerm } from "./model.ts";
import { RecordsPanel } from "./records-panel.tsx";
import { GlossaryTypeView } from "./type-view.tsx";

function useGlossaryData(context: UiComponentContext, revision: number) {
  const [terms, setTerms] = useState<readonly GlossaryTerm[] | null>();
  const [schema, setSchema] = useState<GlossarySchema | null>(null);
  useEffect(() => {
    let active = true;
    void Promise.all([loadGlossary(context), loadGlossarySchema(context)]).then(([rows, nextSchema]) => {
      if (!active || context.signal.aborted) return;
      setTerms(rows);
      setSchema(nextSchema);
    });
    return () => {
      active = false;
    };
  }, [context, revision]);
  return { terms, schema };
}

function HeaderActions({
  context,
  screen,
  onToggleScreen,
  onCreate,
}: {
  readonly context: UiComponentContext;
  readonly screen: "records" | "type";
  readonly onToggleScreen: () => void;
  readonly onCreate: () => void;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const canCreate = context.operations.some(({ name }) => name === "glossary-term.create");
  return (
    <div className="flex items-center gap-2">
      <Button variant="ghost" size="sm" aria-pressed={screen === "type"} onClick={onToggleScreen}>
        {screen === "type" ? t("records") : t("about-type")}
      </Button>
      {canCreate ? (
        <Button size="sm" onClick={onCreate}>
          {t("create")}
        </Button>
      ) : null}
    </div>
  );
}

function GlossaryMain({
  context,
  terms,
  schema,
  screen,
  onOpen,
}: {
  readonly context: UiComponentContext;
  readonly terms: readonly GlossaryTerm[] | null | undefined;
  readonly schema: GlossarySchema | null;
  readonly screen: "records" | "type";
  readonly onOpen: (term: GlossaryTerm) => void;
}): ReactElement {
  const Skeleton = context.component("ui.skeleton");
  if (terms === undefined) return <Skeleton label={t("loading")} />;
  if (terms === null) {
    return (
      <div className="grid gap-2">
        <p role="status">{t("unavailable")}</p>
        <a href={hashHref("catalog")} className="w-fit text-[var(--fs-small)] text-ink underline">
          {t("open-catalog")}
        </a>
      </div>
    );
  }
  return screen === "type" ? (
    <GlossaryTypeView context={context} schema={schema} />
  ) : (
    <RecordsPanel context={context} terms={terms} onOpen={onOpen} />
  );
}

function useGlossaryUiState() {
  const [revision, setRevision] = useState(0);
  const [screen, setScreen] = useState<"records" | "type">("records");
  const [history, setHistory] = useState<readonly GlossaryTerm[]>([]);
  const [creating, setCreating] = useState(false);
  const reload = useCallback(() => {
    setRevision((n) => n + 1);
  }, []);
  const toggleScreen = () => {
    setScreen((p) => (p === "type" ? "records" : "type"));
  };
  return { revision, screen, history, setHistory, creating, setCreating, reload, toggleScreen };
}

export default function GlossaryView({ context }: UiReactComponentProps): ReactElement {
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const ui = useGlossaryUiState();
  const { terms, schema } = useGlossaryData(context, ui.revision);
  const badge = terms ? (
    <span className="tabular-nums text-[var(--fs-small)] text-secondary">{String(terms.length)}</span>
  ) : null;
  const openCreate = () => {
    ui.setCreating(true);
  };
  const actions = (
    <HeaderActions context={context} screen={ui.screen} onToggleScreen={ui.toggleScreen} onCreate={openCreate} />
  );
  return (
    <article className="gl-page flex min-w-0 flex-col gap-3">
      <PageHeader title={t("title")} badge={badge} actions={actions} className="mb-0" />
      <GlossaryMain
        context={context}
        terms={terms}
        schema={schema}
        screen={ui.screen}
        onOpen={(term) => {
          ui.setHistory([term]);
        }}
      />
      <GlossaryDrawers
        context={context}
        terms={terms}
        history={ui.history}
        setHistory={ui.setHistory}
        creating={ui.creating}
        setCreating={ui.setCreating}
        onCreated={ui.reload}
      />
    </article>
  );
}
