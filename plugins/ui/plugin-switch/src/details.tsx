import type { ReactElement } from "react";
import { messages } from "@madarch/contract-i18n";
import type { UiPluginDependency, UiPluginSwitchProps } from "@madarch/contract-ui";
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

function dependencyList(plugins: readonly UiPluginDependency[] = []) {
  return plugins;
}

export function readState(props: UiPluginSwitchProps) {
  const { state, dependents } = props;
  const enabled = "enabled" in state ? state.enabled : state.status === "enabled";
  const activeDependents = enabled ? dependencyList(dependents?.plugins) : [];
  const required = enabled ? [] : dependencyList(props.dependenciesToEnable);
  const blocked = dependents?.mode === "blocking" && activeDependents.length > 0;
  return { enabled, activeDependents, required, blocked, ...switchFlags(props, enabled, blocked) };
}

function switchFlags(props: UiPluginSwitchProps, enabled: boolean, blocked: boolean) {
  const pending = props.state.status === "pending";
  const disabled = props.state.status === "locked" || pending || blocked;
  const retained = enabled && props.retainsRecords === true;
  return { pending, disabled, retained };
}

export type SwitchDetails = ReturnType<typeof readState>;

export function Details({
  id,
  state,
  details,
  showRetained = false,
}: {
  readonly id: string;
  readonly state: UiPluginSwitchProps["state"];
  readonly details: SwitchDetails;
  readonly showRetained?: boolean;
}): ReactElement {
  return (
    <div id={id} className="grid min-w-0 gap-1 text-small text-secondary [overflow-wrap:anywhere]">
      {state.status === "locked" ? <span>{state.reason}</span> : null}
      {details.pending ? <span role="status">{t("pending")}</span> : null}
      {showRetained && details.retained && !details.disabled ? <span>{t("retained-records")}</span> : null}
      <Dependencies message={t("enable-dependencies")} plugins={details.required} />
      <Dependencies
        message={details.blocked ? t("disable-blocked") : t("disable-warning")}
        plugins={details.activeDependents}
      />
    </div>
  );
}
