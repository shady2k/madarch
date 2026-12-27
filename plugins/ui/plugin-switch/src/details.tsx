import type { ReactElement } from "react";
import { messages } from "@madarch/contract-i18n";
import type {
  UiBadgeProps,
  UiComponentContext,
  UiDependencyNode,
  UiDependencyViewProps,
  UiIconProps,
  UiPluginDependency,
  UiPluginSwitchProps,
} from "@madarch/contract-ui";
import en from "../locales/en.json";
import ru from "../locales/ru.json";

export const t = messages("ui.plugin-switch", { en, ru });

export function PanelIcon({
  context,
  name,
  className,
}: {
  readonly context?: UiComponentContext | undefined;
  readonly name: "info" | "lock";
  readonly className: string;
}): ReactElement | null {
  if (!context) return null;
  const Icon = context.component<UiIconProps>("ui.icon");
  return <Icon name={name} size={16} className={className} />;
}

function DependencyChip({
  context,
  plugin,
}: {
  readonly context: UiComponentContext;
  readonly plugin: UiPluginDependency;
}): ReactElement {
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const contracts = plugin.contracts?.length
    ? t("missing-contracts", { contracts: plugin.contracts.join(", ") })
    : undefined;
  return (
    <Badge
      variant="outline"
      wrap
      className="max-w-full flex-wrap items-center gap-x-1 !bg-[var(--surface-card)] !px-2 !text-ink"
    >
      <span className="min-w-0 [overflow-wrap:anywhere]">{plugin.label}</span>
      {contracts ? <span className="text-meta text-muted [overflow-wrap:anywhere]">{contracts}</span> : null}
    </Badge>
  );
}

function DependencyChips({
  context,
  plugins,
}: {
  readonly context?: UiComponentContext | undefined;
  readonly plugins: readonly UiPluginDependency[];
}): ReactElement | null {
  if (!context || plugins.length === 0) return null;
  return (
    <div className="flex min-w-0 flex-wrap gap-1.5">
      {plugins.map((plugin) => (
        <DependencyChip key={plugin.id} context={context} plugin={plugin} />
      ))}
    </div>
  );
}

function readEnabled(state: UiPluginSwitchProps["state"]): boolean {
  if ("enabled" in state) return state.enabled;
  return state.status === "enabled";
}

function dependencyList(plugins: readonly UiPluginDependency[] | undefined): readonly UiPluginDependency[] {
  return plugins ?? [];
}

export function readState(props: UiPluginSwitchProps) {
  const { state, dependents } = props;
  const enabled = readEnabled(state);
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

function requiredPlan(label: string, details: SwitchDetails): readonly UiDependencyNode[] {
  const requiredIds = details.required.map((plugin) => plugin.id);
  const status = details.pending ? "running" : details.enabled ? "done" : "pending";
  const selected = dependencyNode({ id: "selected", label }, "selected", status, requiredIds);
  const required = details.required.map((plugin) => dependencyNode(plugin, "dependency", "waiting"));
  return [selected, ...required];
}

function RequiredPlan({
  context,
  label,
  details,
}: {
  readonly context?: UiComponentContext | undefined;
  readonly label: string;
  readonly details: SwitchDetails;
}): ReactElement | null {
  if (!context || context.hasReactComponent?.("ui.dependency-view") !== true) return null;
  const DependencyView = context.component<UiDependencyViewProps>("ui.dependency-view");
  return <DependencyView nodes={requiredPlan(label, details)} defaultView="responsive" />;
}

function DependencyDetails({
  context,
  label,
  details,
  kind,
}: {
  readonly context?: UiComponentContext | undefined;
  readonly label: string;
  readonly details: SwitchDetails;
  readonly kind: "required" | "warning";
}): ReactElement | null {
  const plugins = kind === "required" ? details.required : details.activeDependents;
  if (plugins.length === 0) return null;
  const message = kind === "required" ? t("enable-dependencies") : t("disable-warning");
  return (
    <div className="grid min-w-0 gap-1.5">
      <span className="min-w-0 text-small font-medium text-ink [overflow-wrap:anywhere]">{message}</span>
      <DependencyChips context={context} plugins={plugins} />
      {kind === "required" ? <RequiredPlan context={context} label={label} details={details} /> : null}
    </div>
  );
}

function BlockedDetails({
  context,
  details,
}: {
  readonly context?: UiComponentContext | undefined;
  readonly details: SwitchDetails;
}): ReactElement {
  return (
    <div className="grid min-w-0 gap-2">
      <div className="flex min-w-0 items-start gap-2">
        <PanelIcon context={context} name="lock" className="mt-0.5 shrink-0 text-[var(--facet-key)]" />
        <span className="min-w-0 text-small font-medium text-ink [overflow-wrap:anywhere]">{t("disable-blocked")}</span>
      </div>
      <DependencyChips context={context} plugins={details.activeDependents} />
      <span className="text-small text-secondary [overflow-wrap:anywhere]">{t("disable-blocked-hint")}</span>
    </div>
  );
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

export function SwitchDetailsBody({
  context,
  label,
  state,
  details,
  showRetained = false,
}: {
  readonly context?: UiComponentContext | undefined;
  readonly label?: string | undefined;
  readonly state: UiPluginSwitchProps["state"];
  readonly details: SwitchDetails;
  readonly showRetained?: boolean;
}): ReactElement {
  if (details.blocked) return <BlockedDetails context={context} details={details} />;
  return (
    <>
      <DetailsNotes state={state} details={details} showRetained={showRetained} />
      {details.activeDependents.length > 0 ? (
        <DependencyDetails context={context} label={label ?? ""} details={details} kind="warning" />
      ) : null}
      {details.required.length > 0 ? (
        <DependencyDetails context={context} label={label ?? ""} details={details} kind="required" />
      ) : null}
    </>
  );
}

export function ConfirmationDependencies({
  context,
  label,
  details,
  retainedMessage,
}: {
  readonly context?: UiComponentContext | undefined;
  readonly label: string;
  readonly details: SwitchDetails;
  readonly retainedMessage?: string | undefined;
}): ReactElement {
  const kind = details.enabled ? "warning" : "required";
  return (
    <>
      {details.retained ? (
        <div className="min-w-0 text-small text-secondary [overflow-wrap:anywhere]">
          {retainedMessage ?? t("retained-records")}
        </div>
      ) : null}
      <DependencyDetails context={context} label={label} details={details} kind={kind} />
    </>
  );
}

export function Details({
  id,
  state,
  details,
  showRetained = false,
  context,
  label,
}: {
  readonly id: string;
  readonly state: UiPluginSwitchProps["state"];
  readonly details: SwitchDetails;
  readonly showRetained?: boolean;
  readonly context?: UiComponentContext | undefined;
  readonly label?: string | undefined;
}): ReactElement {
  return (
    <div id={id} className="grid min-w-0 gap-2 text-small text-secondary [overflow-wrap:anywhere]">
      <SwitchDetailsBody context={context} label={label} state={state} details={details} showRetained={showRetained} />
    </div>
  );
}
