import { useId, useRef, useState, type ReactElement, type ReactNode, type RefObject } from "react";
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
  switchRef,
  placement,
  onClick,
}: {
  readonly Button: UiComponentType<UiButtonProps>;
  readonly label: string;
  readonly descriptionId: string | undefined;
  readonly details: SwitchDetails;
  readonly switchRef: RefObject<HTMLButtonElement | null>;
  readonly placement?: string | undefined;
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
      disabled={details.disabled}
      {...(descriptionId ? { "aria-describedby": descriptionId } : {})}
      className={cn("h-8! w-11! shrink-0 justify-self-end", placement)}
      onClick={onClick}
    >
      <SwitchThumb enabled={details.enabled} />
    </Button>
  );
}

function useRequest(details: SwitchDetails, onChange: UiPluginSwitchProps["onChange"]) {
  const [requested, setRequested] = useState(false);
  const switchRef = useRef<HTMLButtonElement>(null);
  const needsConfirmation = details.retained || details.activeDependents.length > 0 || details.required.length > 0;
  const toggle = () => {
    if (needsConfirmation) setRequested(!requested);
    else onChange(!details.enabled);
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
    showDetails: details.disabled || hasDependencies || confirm,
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

function RowPanel({
  rowLayout,
  children,
}: {
  readonly rowLayout: boolean;
  readonly children: ReactNode;
}): ReactElement {
  return rowLayout ? <div className="col-span-full min-w-0">{children}</div> : <>{children}</>;
}

function SwitchPanels({
  context,
  Button,
  props,
  details,
  request,
  descriptionId,
  rowLayout,
}: {
  readonly context: UiReactComponentProps["context"];
  readonly Button: UiComponentType<UiButtonProps>;
  readonly props: UiPluginSwitchProps;
  readonly details: SwitchDetails;
  readonly request: ReturnType<typeof useRequest>;
  readonly descriptionId: string;
  readonly rowLayout: boolean;
}): ReactElement | null {
  if (!request.showDetails && !request.confirm) return null;
  return (
    <>
      {request.showDetails ? (
        <RowPanel rowLayout={rowLayout}>
          <Details
            id={descriptionId}
            state={props.state}
            details={details}
            showRetained={request.confirm}
            context={context}
            label={props.label}
          />
        </RowPanel>
      ) : null}
      {request.confirm ? (
        <RowPanel rowLayout={rowLayout}>
          <Confirmation Button={Button} enabled={details.enabled} resolve={request.resolve} />
        </RowPanel>
      ) : null}
    </>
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
  const request = useRequest(details, props.onChange);
  const descriptionId = useId();
  const rowLayout = props.layout === "row";
  return (
    <div
      className={rowLayout ? "contents" : "grid min-w-0 justify-items-start gap-1.5"}
      data-state={props.state.status}
    >
      <Toggle
        Button={Button}
        label={props.label}
        descriptionId={request.showDetails ? descriptionId : undefined}
        details={details}
        switchRef={request.switchRef}
        placement={
          rowLayout ? "col-start-2 row-start-1 self-start md:col-start-5 md:row-start-1 md:self-center" : undefined
        }
        onClick={request.toggle}
      />
      <SwitchPanels
        context={context}
        Button={Button}
        props={props}
        details={details}
        request={request}
        descriptionId={descriptionId}
        rowLayout={rowLayout}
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
