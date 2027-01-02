import { useRef, useState, type ReactElement } from "react";
import {
  invokeFormWrite,
  type UiAlertProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiPageHeaderProps,
  type UiPluginDirectoryProps,
} from "@madarch/contract-ui";
import { SECTION_CLS } from "./layout.ts";
import { t } from "./messages.ts";
import { sectionHref } from "./sections.ts";
import {
  pluginGroups,
  pluginText,
  readWorkspacePlugins,
  pluginWriteOperation,
  type PluginEntry,
} from "./plugin-model.ts";

type Props = {
  readonly context: UiComponentContext;
  readonly plugins: readonly PluginEntry[] | null;
  readonly onSaved: (nextPlugins: readonly PluginEntry[] | null) => void;
  readonly headingId: string;
};
type FilterState = { readonly query: string; readonly facets: Readonly<Record<string, string>> };

const isAborted = (signal: AbortSignal) => signal.aborted;

function usePluginUpdate({ context, onSaved, plugins }: Props) {
  const saving = useRef(false);
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState(false);
  const [inventory, setInventory] = useState<{ previous: Props["plugins"]; current: Props["plugins"] }>();
  const canWrite = context.operations.some(({ name }) => name === pluginWriteOperation);
  const change = async (id: string, enabled: boolean) => {
    if (!canWrite || saving.current || isAborted(context.signal)) return;
    saving.current = true;
    setPending(id);
    setError(false);
    const outcome = await invokeFormWrite(() =>
      context.invoke(pluginWriteOperation, enabled ? { enable: [id] } : { disable: [id] }, context.signal),
    );
    if (!isAborted(context.signal)) {
      // Even a lost receipt may mean the operation committed; re-read authoritative metadata.
      const current = await readWorkspacePlugins(context);
      if (!isAborted(context.signal)) {
        setInventory({ previous: plugins, current });
        setError(outcome !== "committed");
        onSaved(current);
      }
    }
    saving.current = false;
    setPending(undefined);
  };
  return { canWrite, pending, error, change, inventory };
}

function matches(plugin: PluginEntry, { query, facets }: FilterState) {
  const value = query.trim().toLocaleLowerCase();
  if (facets.status === "enabled" && !plugin.enabled) return false;
  if (facets.status === "disabled" && plugin.enabled) return false;
  return [pluginText(plugin, "title"), plugin.id, pluginText(plugin, "description")].some((text) =>
    text.toLocaleLowerCase().includes(value),
  );
}

function PluginControls({
  context,
  filter,
  onChange,
  shown,
  total,
}: {
  readonly context: UiComponentContext;
  readonly filter: FilterState;
  readonly onChange: (next: FilterState) => void;
  readonly shown: number;
  readonly total: number;
}): ReactElement {
  const FilterBar = context.component("ui.filter-bar");
  return (
    <FilterBar
      collapsible
      placeholder={t("plugin-search")}
      countLabel={t("plugin-count", { shown, total })}
      facets={[
        {
          id: "status",
          label: t("plugin-status"),
          options: [
            { value: "enabled", label: t("filter-enabled") },
            { value: "disabled", label: t("filter-disabled") },
          ],
        },
      ]}
      query={filter.query}
      selected={filter.facets}
      onChange={onChange}
    />
  );
}

function PluginsHeader(props: Pick<Props, "context" | "headingId">): ReactElement {
  const PageHeader = props.context.component<UiPageHeaderProps>("ui.page-header");
  const Button = props.context.component<UiButtonProps>("ui.button");
  return (
    <PageHeader
      id={props.headingId}
      title={t("plugins")}
      description={t("plugins-desc")}
      className="mb-3"
      actions={
        <Button href={sectionHref("catalogs")} variant="outline" size="sm">
          {t("plugin-catalog-link")}
        </Button>
      }
    />
  );
}

export function PluginsSection(props: Props): ReactElement {
  const { context, plugins } = props;
  const Directory = context.component<UiPluginDirectoryProps>("ui.plugin-directory");
  const Alert = context.component<UiAlertProps>("ui.alert");
  const [filter, setFilter] = useState<FilterState>({ query: "", facets: {} });
  const update = usePluginUpdate(props);
  const all = update.inventory?.previous === plugins ? update.inventory.current : plugins;
  const visible = all?.filter((plugin) => matches(plugin, filter)) ?? [];
  return (
    <section className={SECTION_CLS}>
      <PluginsHeader context={context} headingId={props.headingId} />
      {update.error ? <Alert variant="problem">{t("plugin-update-failed")}</Alert> : null}
      {all ? (
        <Directory
          groups={pluginGroups(visible, all, update.canWrite, update.pending)}
          controls={
            <PluginControls
              context={context}
              filter={filter}
              onChange={setFilter}
              shown={visible.length}
              total={all.length}
            />
          }
          emptyMessage={t("no-plugins")}
          onChange={(id, enabled) => {
            void update.change(id, enabled);
          }}
        />
      ) : (
        <Alert variant="warning">{t("plugins-unavailable")}</Alert>
      )}
    </section>
  );
}
