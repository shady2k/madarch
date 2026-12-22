import { useCallback, useEffect, useMemo, useState, type ReactElement } from "react";
import { hashHref, type UiButtonProps, type UiComponentContext as Ctx } from "@madarch/contract-ui";
import type { UiPageHeaderProps, UiReactComponentProps } from "@madarch/contract-ui";
import { GlossaryDrawers, type GlossaryUi } from "./detail-drawer.tsx";
import { t } from "./messages.ts";
import { glossaryDescriptor, loadGlossary, loadGlossarySchema, parseTerm } from "./model.ts";
import type { GlossaryBindings, GlossaryEnv, GlossaryPage, GlossarySchema, GlossaryTerm } from "./model.ts";
import { RecordsPanel } from "./records-panel.tsx";
import { GlossaryTypeView } from "./type-view.tsx";
type Screen = "records" | "type";
type Data = { glossary: GlossaryPage | null | undefined; schema: GlossarySchema | null; rev: number };
function useGlossaryData(context: Ctx, rev: number, bindings?: GlossaryBindings) {
  const [state, setState] = useState<Data>({ glossary: undefined, schema: null, rev: -1 });
  useEffect(() => {
    let active = true;
    void Promise.all([loadGlossary(context, bindings), loadGlossarySchema(context, bindings)]).then(([g, s]) => {
      if (active && !context.signal.aborted) setState({ glossary: g, schema: s, rev });
    });
    return () => {
      active = false;
    };
  }, [context, rev, bindings]);
  return { glossary: state.glossary, schema: state.schema, busy: state.rev !== rev };
}
function HeaderActions(p: { env: GlossaryEnv; screen: Screen; onToggle: () => void; onCreate: () => void }) {
  const Button = p.env.context.component<UiButtonProps>("ui.button");
  const op = p.env.bindings?.operations?.create;
  const canCreate = Boolean(op && p.env.context.operations.some(({ name }) => name === op));
  return (
    <div className="flex items-center gap-2">
      <Button variant="ghost" size="sm" aria-pressed={p.screen === "type"} onClick={p.onToggle}>
        {p.screen === "type" ? t("records") : t("about-type")}
      </Button>
      {canCreate ? (
        <Button size="sm" disabled={!p.env.schema} onClick={p.onCreate}>
          {t("create")}
        </Button>
      ) : null}
    </div>
  );
}
function StatusBox(p: { text: string; action: ReactElement }): ReactElement {
  return (
    <div className="grid gap-2">
      <p role="status">{p.text}</p>
      {p.action}
    </div>
  );
}
type MainProps = {
  env: GlossaryEnv;
  glossary: GlossaryPage | null | undefined;
  terms: readonly GlossaryTerm[];
  busy: boolean;
  screen: Screen;
  onRetry: () => void;
  onOpen: (term: GlossaryTerm) => void;
  onOpenAboutType: () => void;
};
function GlossaryMain(p: MainProps): ReactElement {
  const [Skeleton, Button] = [
    p.env.context.component("ui.skeleton"),
    p.env.context.component<UiButtonProps>("ui.button"),
  ];
  if (p.glossary === undefined) return <Skeleton label={t("loading")} />;
  if (p.glossary === null) {
    const link = (
      <a href={hashHref("catalog")} className="w-fit text-[var(--fs-small)] text-ink underline">
        {t("open-catalog")}
      </a>
    );
    return <StatusBox text={t("unavailable")} action={link} />;
  }
  if (!p.env.schema) {
    const btn = (
      <Button variant="outline" size="sm" className="w-fit" disabled={p.busy} onClick={p.onRetry}>
        {t("retry")}
      </Button>
    );
    return <StatusBox text={t("schema-unavailable")} action={btn} />;
  }
  if (p.screen === "type")
    return <GlossaryTypeView context={p.env.context} schema={p.env.schema} descriptor={p.env.descriptor} />;
  return (
    <RecordsPanel
      env={p.env}
      terms={p.terms}
      total={p.glossary.total}
      onOpen={p.onOpen}
      onOpenAboutType={p.onOpenAboutType}
    />
  );
}
function useGlossaryUi() {
  const [revision, setRevision] = useState(0);
  const [screen, setScreen] = useState<Screen>("records");
  const [history, setHistory] = useState<readonly GlossaryTerm[]>([]);
  const [creating, setCreating] = useState(false);
  const refresh = useCallback(() => {
    setRevision((n) => n + 1);
  }, []);
  const ui: GlossaryUi = { history, setHistory, creating, setCreating, onCreated: refresh };
  const toggle = () => {
    setScreen((x) => (x === "type" ? "records" : "type"));
  };
  const open = (term: GlossaryTerm) => {
    setHistory([term]);
  };
  const openType = () => {
    setScreen("type");
  };
  const openCreate = () => {
    setCreating(true);
  };
  return { revision, screen, ui, refresh, toggle, open, openType, openCreate };
}
const parseTerms = (g: GlossaryPage | null | undefined, s: GlossarySchema | null) =>
  s && g ? g.rows.map((r) => parseTerm(r, s)).filter((x): x is GlossaryTerm => x !== undefined) : [];
export default function GlossaryView({ context }: UiReactComponentProps): ReactElement {
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const bindings = context.props?.glossary;
  const s = useGlossaryUi();
  const { glossary, schema, busy } = useGlossaryData(context, s.revision, bindings);
  const env: GlossaryEnv = { context, bindings, schema, descriptor: glossaryDescriptor(context, bindings) };
  const terms = useMemo(() => parseTerms(glossary, schema), [glossary, schema]);
  const badge = glossary ? (
    <span className="tabular-nums text-[var(--fs-small)] text-secondary">{String(glossary.total)}</span>
  ) : null;
  const actions = <HeaderActions env={env} screen={s.screen} onToggle={s.toggle} onCreate={s.openCreate} />;
  return (
    <article className="gl-page flex min-w-0 flex-col gap-3">
      <PageHeader title={t("title")} badge={badge} actions={actions} className="mb-0" />
      <GlossaryMain
        env={env}
        glossary={glossary}
        terms={terms}
        busy={busy}
        screen={s.screen}
        onRetry={s.refresh}
        onOpen={s.open}
        onOpenAboutType={s.openType}
      />
      <GlossaryDrawers env={env} terms={terms} ui={s.ui} />
    </article>
  );
}
