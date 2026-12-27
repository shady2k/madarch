import { useId, useRef, useState, type ReactElement, type RefObject } from "react";
import {
  cn,
  type UiButtonProps,
  type UiPluginSwitchProps,
  type UiReactComponentProps,
  type UiComponentType,
} from "@madarch/contract-ui";
import {
  ConfirmationDependencies,
  PanelIcon,
  SwitchDetailsBody,
  readState,
  t,
  type SwitchDetails,
} from "./details.tsx";

function SwitchThumb({ enabled }: { readonly enabled: boolean }): ReactElement {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex h-5 w-9 items-center rounded-full border border-line p-0.5",
        enabled ? "justify-end bg-action-bg" : "justify-start bg-[var(--surface-hover)]",
      )}
    >
      <span className={cn("size-3.5 rounded-full", enabled ? "bg-action-ink" : "bg-muted")} />
    </span>
  );
}

function Toggle({
  Button,
  label,
  descriptionId,
  details,
  blockedOnly,
  switchRef,
  onClick,
}: {
  readonly Button: UiComponentType<UiButtonProps>;
  readonly label: string;
  readonly descriptionId: string | undefined;
  readonly details: SwitchDetails;
  readonly blockedOnly: boolean;
  readonly switchRef: RefObject<HTMLButtonElement | null>;
  readonly onClick: () => void;
}): ReactElement {
  return (
    <Button
      ref={switchRef}
      role="switch"
      variant="ghost"
      size="icon"
      aria-label={label}
      aria-checked={details.enabled}
      aria-busy={details.pending}
      disabled={blockedOnly ? false : details.disabled}
      {...(blockedOnly ? { "aria-disabled": true } : {})}
      {...(descriptionId ? { "aria-describedby": descriptionId } : {})}
      className="col-start-2 row-start-1 h-8! w-11! shrink-0 justify-self-end self-start min-[741px]:col-start-5 min-[741px]:self-center"
      onClick={onClick}
    >
      <SwitchThumb enabled={details.enabled} />
    </Button>
  );
}

function useRequest(details: SwitchDetails, onChange: UiPluginSwitchProps["onChange"], detailsOnRequest: boolean) {
  const [requested, setRequested] = useState(false);
  const switchRef = useRef<HTMLButtonElement>(null);
  const needsConfirmation = details.retained || details.activeDependents.length > 0 || details.required.length > 0;
  const blockedOnly = detailsOnRequest && details.blocked && !details.pending && !details.locked;
  const toggle = () => {
    if (blockedOnly) {
      setRequested((open) => !open);
      return;
    }
    if (needsConfirmation) {
      setRequested(!requested);
    } else onChange(!details.enabled);
  };
  const resolve = (accepted: boolean) => {
    setRequested(false);
    switchRef.current?.focus();
    if (accepted) onChange(!details.enabled);
  };
  const confirm = requested && !details.disabled && needsConfirmation;
  const hasDependencies = details.required.length > 0 || details.activeDependents.length > 0;
  return {
    switchRef,
    toggle,
    resolve,
    blockedOnly,
    showDetails: detailsOnRequest ? details.pending || requested : details.disabled || hasDependencies || confirm,
    confirm,
  };
}

function confirmationTitle(enabled: boolean, label: string): string {
  return enabled ? t("disable-confirm-title", { name: label }) : t("enable-confirm-title", { name: label });
}

function ConfirmationContent({
  context,
  props,
  details,
}: {
  readonly context: UiReactComponentProps["context"];
  readonly props: UiPluginSwitchProps;
  readonly details: SwitchDetails;
}): ReactElement {
  return (
    <div className="grid min-w-0 gap-2">
      <div className="flex min-w-0 items-start gap-2">
        <PanelIcon context={context} name="info" className="mt-0.5 shrink-0 text-[var(--text-secondary)]" />
        <span className="min-w-0 text-small font-semibold text-ink [overflow-wrap:anywhere]">
          {confirmationTitle(details.enabled, props.label)}
        </span>
      </div>
      <ConfirmationDependencies
        context={context}
        label={props.label}
        details={details}
        retainedMessage={props.retainedMessage}
      />
    </div>
  );
}

function ConfirmationActions({
  Button,
  enabled,
  resolve,
}: {
  readonly Button: UiComponentType<UiButtonProps>;
  readonly enabled: boolean;
  readonly resolve: (accepted: boolean) => void;
}): ReactElement {
  const actionClass = "h-11! w-full min-[741px]:h-8! min-[741px]:w-auto";
  return (
    <div className="ui-plugin-switch-actions flex flex-col-reverse gap-2 min-[741px]:flex-row min-[741px]:justify-end">
      <Button
        size="sm"
        variant="outline"
        className={actionClass}
        onClick={() => {
          resolve(false);
        }}
      >
        {t("cancel")}
      </Button>
      <Button
        size="sm"
        className={actionClass}
        onClick={() => {
          resolve(true);
        }}
      >
        {enabled ? t("disable") : t("enable")}
      </Button>
    </div>
  );
}

type PanelKind = "blocked" | "confirmation" | "details";

const PANEL_BASE =
  "ui-plugin-switch-panel col-span-full grid min-w-0 gap-3 rounded-[var(--radius-control)] border " +
  "px-3.5 py-3 text-small";
const PANEL_TONE: Readonly<Record<PanelKind, string>> = {
  blocked: "border-[var(--facet-key-line)] bg-[var(--facet-key-soft)]",
  confirmation:
    "border-[var(--border-strong)] bg-[var(--surface-soft)] min-[741px]:grid-cols-[minmax(0,1fr)_auto] " +
    "min-[741px]:items-center min-[741px]:gap-x-4",
  details: "border-[var(--border)] bg-[var(--surface-soft)]",
};

function panelKind(details: SwitchDetails, confirm: boolean): PanelKind {
  if (confirm) return "confirmation";
  return details.blocked ? "blocked" : "details";
}

function SwitchPanel({
  context,
  Button,
  props,
  details,
  request,
  descriptionId,
}: {
  readonly context: UiReactComponentProps["context"];
  readonly Button: UiComponentType<UiButtonProps>;
  readonly props: UiPluginSwitchProps;
  readonly details: SwitchDetails;
  readonly request: ReturnType<typeof useRequest>;
  readonly descriptionId: string;
}): ReactElement | null {
  if (!request.showDetails) return null;
  const kind = panelKind(details, request.confirm);
  return (
    <div id={descriptionId} className={cn(PANEL_BASE, PANEL_TONE[kind])} data-variant={kind}>
      {kind === "confirmation" ? (
        <>
          <ConfirmationContent context={context} props={props} details={details} />
          <ConfirmationActions Button={Button} enabled={details.enabled} resolve={request.resolve} />
        </>
      ) : (
        <SwitchDetailsBody
          context={context}
          label={props.label}
          state={props.state}
          details={details}
          showRetained={request.confirm}
        />
      )}
    </div>
  );
}

function SwitchControl({
  context,
  props,
}: {
  readonly context: UiReactComponentProps["context"];
  readonly props: UiPluginSwitchProps;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const details = readState(props);
  const request = useRequest(details, props.onChange, props.detailsOnRequest === true);
  const descriptionId = useId();
  return (
    <div className="contents" data-state={props.state.status}>
      <Toggle
        Button={Button}
        label={props.label}
        descriptionId={request.showDetails ? descriptionId : undefined}
        details={details}
        blockedOnly={request.blockedOnly}
        switchRef={request.switchRef}
        onClick={request.toggle}
      />
      <SwitchPanel
        context={context}
        Button={Button}
        props={props}
        details={details}
        request={request}
        descriptionId={descriptionId}
      />
    </div>
  );
}

export default function PluginSwitch({
  context,
  props,
}: UiReactComponentProps<UiPluginSwitchProps>): ReactElement | null {
  if (!props?.state) return null;
  return <SwitchControl key={props.state.status} context={context} props={props} />;
}
