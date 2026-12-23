import { useCallback, useEffect, useState, type ReactElement } from "react";
import {
  hashHref,
  type UiButtonProps,
  type UiComponentContext,
  type UiPageHeaderProps,
  type UiReactComponentProps,
  type UiTabsProps,
} from "@madarch/contract-ui";
import { PluginsSection } from "./admin-plugins.tsx";
import { CatalogsAside } from "./catalogs-aside.tsx";
import { WorkspaceNavigationSection } from "./admin-navigation.tsx";
import { WorkspaceSection } from "./admin-space.tsx";
import { t } from "./messages.ts";
import { loadSettingsData, type SettingsData } from "./model.ts";
import { PairingForm } from "./pairing.tsx";
import { PersonalSettings } from "./personal.tsx";
function initialTab(): "personal" | "admin" {
  const [, query] = (typeof location === "undefined" ? "" : location.hash).split("?");
  return new URLSearchParams(query).get("tab") === "admin" ? "admin" : "personal";
}
function useSettingsTab() {
  const state = useState(initialTab);
  const [, setTab] = state;
  useEffect(() => {
    const syncTab = () => {
      setTab(initialTab());
    };
    window.addEventListener("hashchange", syncTab);
    return () => {
      window.removeEventListener("hashchange", syncTab);
    };
  }, [setTab]);
  return state;
}
function useSettingsData(context: UiComponentContext, revision: number) {
  const [data, setData] = useState<SettingsData>();
  useEffect(() => {
    let active = true;
    void loadSettingsData(context).then((next) => {
      if (active && !context.signal.aborted) setData(next);
    });
    return () => {
      active = false;
    };
  }, [context, revision]);
  return data;
}
function AdminPanel({
  context,
  data,
  onSaved,
}: {
  readonly context: UiComponentContext;
  readonly data: SettingsData | undefined;
  readonly onSaved: () => void;
}): ReactElement {
  const Skeleton = context.component("ui.skeleton");
  if (!data) return <Skeleton label={t("loading")} />;
  return (
    <div role="tabpanel" className="pref-wrap mt-4 flex min-w-0 flex-col gap-0 min-[901px]:mt-5">
      <WorkspaceSection context={context} workspace={data.workspace} template={data.template} onSaved={onSaved} />
      {context.operations.some(({ name }) => name === "workspace.navigation") ? (
        <WorkspaceNavigationSection
          context={context}
          workspaceId={data.workspace?.id ?? ""}
          counts={data.counts}
          onSaved={onSaved}
        />
      ) : null}
      <PairingForm context={context} />
      <PluginsSection key={data.workspace?.id} context={context} plugins={data.plugins} onSaved={onSaved} />
      <CatalogsAside context={context} sources={data.sources} />
    </div>
  );
}
function switchTab(id: string, setTab: (next: "personal" | "admin") => void): void {
  const next = id === "admin" ? "admin" : "personal";
  const [base = "#settings"] = (location.hash || "#settings").split("?");
  history.replaceState(history.state, "", `${base}?tab=${next}`);
  setTab(next);
}
const settingsTabs = () => [
  { id: "personal", label: t("tab-personal") },
  { id: "admin", label: t("tab-admin") },
];
export default function SettingsView({ context }: UiReactComponentProps): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const Tabs = context.component<UiTabsProps>("ui.tabs");
  const [tab, setTab] = useSettingsTab();
  const [revision, setRevision] = useState(0);
  const data = useSettingsData(context, revision);
  const onSaved = useCallback(() => {
    setRevision((n) => n + 1);
    context.reload?.();
  }, [context]);
  const tabs = settingsTabs();
  const action = (
    <Button href={hashHref("catalog")} variant="outline" size="sm" className="shrink-0 px-2.5 font-medium">
      {t("entity-catalog")}
    </Button>
  );
  const body =
    tab === "personal" ? (
      <PersonalSettings context={context} />
    ) : (
      <AdminPanel context={context} data={data} onSaved={onSaved} />
    );
  return (
    <article className="pref-page min-w-0">
      <PageHeader title={t("title")} actions={action} className="mb-3" />
      <Tabs
        activeId={tab}
        label={t("tabs-label")}
        className="w-full"
        items={tabs}
        onSelect={(id) => {
          switchTab(id, setTab);
        }}
      />
      {body}
    </article>
  );
}
