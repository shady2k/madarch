import { useCallback, useEffect, useState, type ReactElement } from "react";
import {
  hashHref,
  type UiButtonProps,
  type UiComponentContext,
  type UiPageHeaderProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { GlossaryDrawers, type GlossaryUi } from "./detail-drawer.tsx";
import { t, type FieldOwner } from "./messages.ts";
import {
  glossaryDescriptor,
  loadGlossary,
  loadGlossarySchema,
  type GlossaryPage,
  type GlossarySchema,
  type GlossaryTerm,
} from "./model.ts";
import { RecordsPanel } from "./records-panel.tsx";
import { GlossaryTypeView } from "./type-view.tsx";

type Screen = "records" | "type";
type Ctx = UiComponentContext;
function useGlossaryData(context: Ctx, revision: number) {
  const [glossary, setGlossary] = useState<GlossaryPage | null>();
  const [schema, setSchema] = useState<GlossarySchema | null>(null);
  useEffect(() => {
    let active = true;
    void Promise.all([loadGlossary(context), loadGlossarySchema(context)]).then(([page, nextSchema]) => {
      if (!active || context.signal.aborted) return;
      setGlossary(page);
      setSchema(nextSchema);
    });
    return () => {
      active = false;
    };
  }, [context, revision]);
  return { glossary, schema };
}

function HeaderActions(p: { context: Ctx; screen: Screen; onToggle: () => void; onCreate: () => void }): ReactElement {
  const Button = p.context.component<UiButtonProps>("ui.button");
  const canCreate = p.context.operations.some(({ name }) => name === "glossary-term.create");
  return (
    <div className="flex items-center gap-2">
      <Button variant="ghost" size="sm" aria-pressed={p.screen === "type"} onClick={p.onToggle}>
        {p.screen === "type" ? t("records") : t("about-type")}
      </Button>
      {canCreate ? (
        <Button size="sm" onClick={p.onCreate}>
          {t("create")}
        </Button>
      ) : null}
    </div>
  );
}

type MainProps = {
  context: Ctx;
  terms: readonly GlossaryTerm[] | null | undefined;
  total: number;
  schema: GlossarySchema | null;
  descriptor: FieldOwner | undefined;
  screen: Screen;
  onOpen: (term: GlossaryTerm) => void;
  onOpenAboutType: () => void;
};
function GlossaryMain(p: MainProps): ReactElement {
  const Skeleton = p.context.component("ui.skeleton");
  if (p.terms === undefined) return <Skeleton label={t("loading")} />;
  if (p.terms === null) {
    return (
      <div className="grid gap-2">
        <p role="status">{t("unavailable")}</p>
        <a href={hashHref("catalog")} className="w-fit text-[var(--fs-small)] text-ink underline">
          {t("open-catalog")}
        </a>
      </div>
    );
  }
  return p.screen === "type" ? (
    <GlossaryTypeView context={p.context} schema={p.schema} descriptor={p.descriptor} />
  ) : (
    <RecordsPanel
      context={p.context}
      terms={p.terms}
      total={p.total}
      schema={p.schema}
      descriptor={p.descriptor}
      onOpen={p.onOpen}
      onOpenAboutType={p.onOpenAboutType}
    />
  );
}

function useGlossaryUiState() {
  const [revision, setRevision] = useState(0);
  const [screen, setScreen] = useState<Screen>("records");
  const [history, setHistory] = useState<readonly GlossaryTerm[]>([]);
  const [creating, setCreating] = useState(false);
  const onCreated = useCallback(() => {
    setRevision((n) => n + 1);
  }, []);
  const ui: GlossaryUi = { history, setHistory, creating, setCreating, onCreated };
  return {
    revision,
    screen,
    ui,
    toggle: () => {
      setScreen((p) => (p === "type" ? "records" : "type"));
    },
    openType: () => {
      setScreen("type");
    },
    openCreate: () => {
      setCreating(true);
    },
    openTerm: (term: GlossaryTerm) => {
      setHistory([term]);
    },
  };
}

const resolveGlossary = (page: GlossaryPage | null | undefined) => ({
  terms: page === undefined ? undefined : (page?.terms ?? null),
  total: page?.total ?? 0,
  all: page?.terms ?? [],
});

export default function GlossaryView({ context }: UiReactComponentProps): ReactElement {
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const s = useGlossaryUiState();
  const { glossary, schema } = useGlossaryData(context, s.revision);
  const descriptor = glossaryDescriptor(context);
  const data = resolveGlossary(glossary);
  const badge = glossary ? (
    <span className="tabular-nums text-[var(--fs-small)] text-secondary">{String(glossary.total)}</span>
  ) : null;
  const actions = <HeaderActions context={context} screen={s.screen} onToggle={s.toggle} onCreate={s.openCreate} />;
  const main = {
    context,
    ...data,
    schema,
    descriptor,
    screen: s.screen,
    onOpen: s.openTerm,
    onOpenAboutType: s.openType,
  };
  return (
    <article className="gl-page flex min-w-0 flex-col gap-3">
      <PageHeader title={t("title")} badge={badge} actions={actions} className="mb-0" />
      <GlossaryMain {...main} />
      <GlossaryDrawers context={context} terms={data.all} ui={s.ui} />
    </article>
  );
}
