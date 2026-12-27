import { useId, useRef, useState, type ReactElement, type RefObject } from "react";
import {
  cn,
  type UiButtonProps,
  type UiPluginSwitchProps,
  type UiReactComponentProps,
  type UiComponentType,
} from "@madarch/contract-ui";
import { Details, readState, t, type SwitchDetails } from "./details.tsx";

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
      className="h-8! w-11! shrink-0 justify-self-end"
      onClick={onClick}
    >
      <SwitchThumb enabled={details.enabled} />
    </Button>
  );
}

function hasSpaceBelow(el: HTMLElement | null): boolean {
  if (!el) return true;
  const bottom = el.getBoundingClientRect().bottom;
  let limit = window.innerHeight;
  for (let parent = el.parentElement; parent; parent = parent.parentElement) {
    const overflowY = getComputedStyle(parent).overflowY;
    if (overflowY === "auto" || overflowY === "scroll" || overflowY === "hidden" || overflowY === "clip") {
      limit = Math.min(limit, parent.getBoundingClientRect().bottom);
      break;
    }
  }
  return limit - bottom >= 180;
}

function useRequest(details: SwitchDetails, onChange: UiPluginSwitchProps["onChange"], detailsOnRequest: boolean) {
  const [requested, setRequested] = useState(false);
  const [placeAbove, setPlaceAbove] = useState(false);
  const switchRef = useRef<HTMLButtonElement>(null);
  const needsConfirmation = details.retained || details.activeDependents.length > 0 || details.required.length > 0;
  const blockedOnly = detailsOnRequest && details.blocked && !details.pending && !details.locked;
  const updatePlacement = () => {
    setPlaceAbove(!hasSpaceBelow(switchRef.current));
  };
  const toggle = () => {
    if (blockedOnly) {
      if (!requested) updatePlacement();
      setRequested((open) => !open);
      return;
    }
    if (needsConfirmation) {
      if (!requested) updatePlacement();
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
    placeAbove,
    toggle,
    resolve,
    blockedOnly,
    showDetails: detailsOnRequest ? details.pending || requested : details.disabled || hasDependencies || confirm,
    confirm,
  };
}

function Confirmation({
  Button,
  enabled,
  resolve,
}: {
  readonly Button: UiComponentType<UiButtonProps>;
  readonly enabled: boolean;
  readonly resolve: (accepted: boolean) => void;
}): ReactElement {
  return (
    <div className="flex flex-wrap gap-1.5">
      <Button
        size="sm"
        onClick={() => {
          resolve(true);
        }}
      >
        {enabled ? t("disable") : t("enable")}
      </Button>
      <Button
        size="sm"
        variant="outline"
        onClick={() => {
          resolve(false);
        }}
      >
        {t("cancel")}
      </Button>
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
    <div
      className={cn("grid min-w-0 justify-items-end gap-1.5", props.detailsOnRequest ? "md:relative" : "relative")}
      data-state={props.state.status}
    >
      <Toggle
        Button={Button}
        label={props.label}
        descriptionId={request.showDetails ? descriptionId : undefined}
        details={details}
        blockedOnly={request.blockedOnly}
        switchRef={request.switchRef}
        onClick={request.toggle}
      />
      {request.showDetails ? (
        <div
          className={cn(
            props.detailsOnRequest
              ? cn(
                  "absolute left-0 right-0 z-20 w-auto rounded-[var(--radius-control)] border border-[var(--border-strong)] bg-[var(--surface-card)] px-3 py-2 text-left shadow-md md:left-auto md:right-0 md:w-max md:max-w-[26rem]",
                  request.placeAbove ? "bottom-full mb-1.5" : "top-full mt-1.5",
                )
              : "w-[min(22rem,calc(100vw-3rem))] justify-self-end md:w-max md:max-w-[28rem]",
          )}
        >
          <Details
            id={descriptionId}
            state={props.state}
            details={details}
            showRetained={request.confirm}
            compact={props.detailsOnRequest === true}
            context={context}
            label={props.label}
          />
          {request.confirm && props.detailsOnRequest ? (
            <div className="mt-2">
              <Confirmation Button={Button} enabled={details.enabled} resolve={request.resolve} />
            </div>
          ) : null}
        </div>
      ) : null}
      {request.confirm && !props.detailsOnRequest ? (
        <Confirmation Button={Button} enabled={details.enabled} resolve={request.resolve} />
      ) : null}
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
