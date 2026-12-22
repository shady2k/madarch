import { useCallback, useEffect, useMemo, useState, type ReactElement } from "react";
import {
  hashHref,
  type UiButtonProps,
  type UiComponentContext,
  type UiPageHeaderProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { GlossaryDrawers, type GlossaryUi } from "./detail-drawer.tsx";
import { t } from "./messages.ts";
import {
  glossaryDescriptor,
  loadGlossary,
  loadGlossarySchema,
  parseTerm,
  type GlossaryBindings,
  type GlossaryEnv,
  type GlossaryPage,
  type GlossarySchema,
  type GlossaryTerm,
} from "./model.ts";
import { RecordsPanel } from "./records-panel.tsx";
import { GlossaryTypeView } from "./type-view.tsx";

type Screen = "records" | "type";
function useGlossaryData(context: UiComponentContext, revision: number, bindings?: GlossaryBindings) {
  const [glossary, setGlossary] = useState<GlossaryPage | null>();
  const [schema, setSchema] = useState<GlossarySchema | null>(null);
  useEffect(() => {
    let active = true;
    void Promise.all([loadGlossary(context, bindings), loadGlossarySchema(context, bindings)]).then(([page, next]) => {
      if (!active || context.signal.aborted) return;
      setGlossary(page);
      setSchema(next);
    });
    return () => {
      active = false;
    };
  }, [context, revision, bindings]);
  return { glossary, schema };
}

function HeaderActions(p: {
  env: GlossaryEnv;
  screen: Screen;
  onToggle: () => void;
  onCreate: () => void;
}): ReactElement {
  const Button = p.env.context.component<UiButtonProps>("ui.button");
  const op = p.env.bindings?.operations?.create;
  const canCreate = Boolean(op && p.env.context.operations.some(({ name }) => name === op));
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

function GlossaryMain(p: {
  env: GlossaryEnv;
  terms: readonly GlossaryTerm[] | null | undefined;
  total: number;
  screen: Screen;
  onOpen: (term: GlossaryTerm) => void;
  onOpenAboutType: () => void;
}): ReactElement {
  const Skeleton = p.env.context.component("ui.skeleton");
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
    <GlossaryTypeView context={p.env.context} schema={p.env.schema} descriptor={p.env.descriptor} />
  ) : (
    <RecordsPanel env={p.env} terms={p.terms} total={p.total} onOpen={p.onOpen} onOpenAboutType={p.onOpenAboutType} />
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
  const toggle = () => {
    setScreen((p) => (p === "type" ? "records" : "type"));
  };
  const openType = () => {
    setScreen("type");
  };
  const openCreate = () => {
    setCreating(true);
  };
  const openTerm = (term: GlossaryTerm) => {
    setHistory([term]);
  };
  return {
    revision,
    screen,
    ui: { history, setHistory, creating, setCreating, onCreated } as GlossaryUi,
    toggle,
    openType,
    openCreate,
    openTerm,
  };
}

export default function GlossaryView({ context }: UiReactComponentProps): ReactElement {
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const bindings = context.props?.glossary;
  const s = useGlossaryUiState();
  const { glossary, schema } = useGlossaryData(context, s.revision, bindings);
  const env: GlossaryEnv = { context, bindings, schema, descriptor: glossaryDescriptor(context, bindings) };
  const parsed = useMemo(
    () => glossary?.rows.map((r) => parseTerm(r, schema)).filter((x): x is GlossaryTerm => x !== undefined),
    [glossary, schema],
  );
  const badge = glossary ? (
    <span className="tabular-nums text-[var(--fs-small)] text-secondary">{String(glossary.total)}</span>
  ) : null;
  const actions = <HeaderActions env={env} screen={s.screen} onToggle={s.toggle} onCreate={s.openCreate} />;
  return (
    <article className="gl-page flex min-w-0 flex-col gap-3">
      <PageHeader title={t("title")} badge={badge} actions={actions} className="mb-0" />
      <GlossaryMain
        env={env}
        terms={glossary === undefined ? undefined : (parsed ?? null)}
        total={glossary?.total ?? 0}
        screen={s.screen}
        onOpen={s.openTerm}
        onOpenAboutType={s.openType}
      />
      <GlossaryDrawers env={env} terms={parsed ?? []} ui={s.ui} />
    </article>
  );
}
