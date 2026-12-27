import type { ReactElement } from "react";
import { messages } from "@madarch/contract-i18n";
import type {
  UiComponentContext,
  UiDependencyNode,
  UiDependencyViewProps,
  UiPluginDependency,
  UiPluginSwitchProps,
} from "@madarch/contract-ui";
import en from "../locales/en.json";
import ru from "../locales/ru.json";

export const t = messages("ui.plugin-switch", { en, ru });

function Dependencies({
  message,
  plugins,
}: {
  readonly message: string;
  readonly plugins: readonly UiPluginDependency[];
}) {
  if (plugins.length === 0) return null;
  return (
    <div>
      <div>{message}</div>
      <ul className="m-0 list-inside list-disc p-0">
        {plugins.map((plugin) => (
          <li key={plugin.id}>
            {plugin.label}
            {plugin.contracts?.length ? (
              <span> — {t("missing-contracts", { contracts: plugin.contracts.join(", ") })}</span>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

const dependencyList = (plugins: readonly UiPluginDependency[] = []) => plugins;
export function readState(props: UiPluginSwitchProps) {
  const { state, dependents } = props;
  const enabled = "enabled" in state ? state.enabled : state.status === "enabled";
  const activeDependents = enabled ? dependencyList(dependents?.plugins) : [];
  const required = enabled ? [] : dependencyList(props.dependenciesToEnable);
  const blocked = dependents?.mode === "blocking" && activeDependents.length > 0;
  return { enabled, activeDependents, required, blocked, ...switchFlags(props, enabled, blocked) };
}

function switchFlags(props: UiPluginSwitchProps, enabled: boolean, blocked: boolean) {
  const locked = props.state.status === "locked";
  const pending = props.state.status === "pending";
  const disabled = locked || pending || blocked;
  const retained = enabled && props.retainsRecords === true;
  return { locked, pending, disabled, retained };
}

export type SwitchDetails = ReturnType<typeof readState>;
function dependencyNode(
  plugin: UiPluginDependency,
  reason: UiDependencyNode["reason"],
  status: UiDependencyNode["status"],
  dependsOn: readonly string[] = [],
): UiDependencyNode {
  const contracts = plugin.contracts?.length
    ? t("missing-contracts", { contracts: plugin.contracts.join(", ") })
    : undefined;
  return {
    id: plugin.id,
    title: plugin.label,
    kind: "plugin",
    unit: "plugin",
    pluginId: plugin.id,
    pluginName: plugin.label,
    dependsOn,
    reason,
    status,
    counters: {},
    ...(contracts ? { summary: contracts } : {}),
  };
}
function dependencyPlan(label: string, details: SwitchDetails): readonly UiDependencyNode[] {
  const requiredIds = details.required.map((plugin) => plugin.id);
  const status = details.pending ? "running" : details.enabled ? "done" : "pending";
  const required = details.required.map((plugin) => dependencyNode(plugin, "dependency", "waiting"));
  const active = details.activeDependents.map((plugin) => dependencyNode(plugin, "dependency", "done"));
  return [dependencyNode({ id: "selected", label }, "selected", status, requiredIds), ...required, ...active];
}
function DetailsNotes({
  state,
  details,
  showRetained,
}: {
  readonly state: UiPluginSwitchProps["state"];
  readonly details: SwitchDetails;
  readonly showRetained: boolean;
}): ReactElement {
  const retained = showRetained && details.retained && !details.disabled;
  return (
    <>
      {state.status === "locked" ? <span>{state.reason}</span> : null}
      {details.pending ? <span role="status">{t("pending")}</span> : null}
      {retained ? <span>{t("retained-records")}</span> : null}
    </>
  );
}
function DependencyFallback({ details }: { readonly details: SwitchDetails }): ReactElement {
  return (
    <>
      <Dependencies message={t("enable-dependencies")} plugins={details.required} />
      <Dependencies
        message={details.blocked ? t("disable-blocked") : t("disable-warning")}
        plugins={details.activeDependents}
      />
    </>
  );
}
function hasPlan(context?: UiComponentContext, label?: string, details?: SwitchDetails): boolean {
  if (!context || !label || !details) return false;
  if (context.hasReactComponent?.("ui.dependency-view") !== true) return false;
  return details.required.length > 0 || details.activeDependents.length > 0;
}
function DetailsContent({
  context,
  label,
  state,
  details,
  showRetained,
  compact,
}: {
  readonly context?: UiComponentContext | undefined;
  readonly label?: string | undefined;
  readonly state: UiPluginSwitchProps["state"];
  readonly details: SwitchDetails;
  readonly showRetained: boolean;
  readonly compact: boolean;
}): ReactElement {
  const notes = <DetailsNotes state={state} details={details} showRetained={showRetained} />;
  if (compact || !hasPlan(context, label, details) || !context || !label) {
    return (
      <>
        {notes}
        <DependencyFallback details={details} />
      </>
    );
  }
  const DependencyView = context.component<UiDependencyViewProps>("ui.dependency-view");
  return (
    <>
      {notes}
      {details.required.length > 0 ? <div>{t("enable-dependencies")}</div> : null}
      {details.activeDependents.length > 0 ? (
        <div>{details.blocked ? t("disable-blocked") : t("disable-warning")}</div>
      ) : null}
      <DependencyView nodes={dependencyPlan(label, details)} defaultView="responsive" />
    </>
  );
}

export function Details({
  id,
  state,
  details,
  showRetained = false,
  compact = false,
  context,
  label,
}: {
  readonly id: string;
  readonly state: UiPluginSwitchProps["state"];
  readonly details: SwitchDetails;
  readonly showRetained?: boolean;
  readonly compact?: boolean;
  readonly context?: UiComponentContext | undefined;
  readonly label?: string | undefined;
}): ReactElement {
  return (
    <div id={id} className="grid min-w-0 gap-1 text-small text-secondary [overflow-wrap:anywhere]">
      <DetailsContent
        context={context}
        label={label}
        state={state}
        details={details}
        showRetained={showRetained}
        compact={compact}
      />
    </div>
  );
}
