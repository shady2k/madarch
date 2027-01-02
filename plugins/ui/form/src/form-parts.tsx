import {
  Children,
  cloneElement,
  isValidElement,
  useId,
  type HTMLAttributes,
  type ReactElement,
  type ReactNode,
} from "react";
import { cn, type UiFormFieldProps, type UiFormLayoutProps } from "@madarch/contract-ui";

interface FieldControlProps {
  id?: string;
  placeholder?: string;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
}

type FieldChild = ReactElement<FieldControlProps>;

function singleChild(children: ReactNode): FieldChild | undefined {
  const list = Children.toArray(children);
  return list.length === 1 && isValidElement<FieldControlProps>(list[0]) ? list[0] : undefined;
}

function trimmed(value: string | undefined): string | undefined {
  return value?.trim() ? value : undefined;
}

export function renderFormLayout(raw: UiFormLayoutProps): ReactElement {
  const { className, variant = "default", children, ...rest } = raw;
  return (
    <div
      className={cn("ui-form-layout", className)}
      data-variant={variant}
      {...(rest as HTMLAttributes<HTMLDivElement>)}
    >
      {children}
    </div>
  );
}

function controlIdFor(rawId: string | undefined, child: FieldChild | undefined, generatedId: string): string {
  const existing = child?.props.id;
  const existingId = typeof existing === "string" && existing !== "" ? existing : undefined;
  return rawId ?? existingId ?? `${generatedId}-control`;
}

function mergeDescribedBy(child: FieldChild | undefined, ids: ReadonlyArray<string | undefined>): string | undefined {
  const existing = child?.props["aria-describedby"];
  const parts: string[] = [];
  if (typeof existing === "string" && existing !== "") parts.push(existing);
  for (const id of ids) if (id) parts.push(id);
  return parts.length ? parts.join(" ") : undefined;
}

function fieldExtraProps(
  child: FieldChild | undefined,
  controlId: string,
  placeholder: string | undefined,
  describedBy: string | undefined,
  invalid: boolean,
): FieldControlProps {
  if (!child) return {};
  const extra: FieldControlProps = {};
  if (typeof child.props.id !== "string" || child.props.id === "") extra.id = controlId;
  if (placeholder !== undefined && child.props.placeholder === undefined) extra.placeholder = placeholder;
  if (invalid) extra["aria-invalid"] = true;
  if (describedBy !== undefined) extra["aria-describedby"] = describedBy;
  return extra;
}

function FieldLabelPart(p: {
  readonly label: string;
  readonly required: boolean | undefined;
  readonly htmlFor: string;
}): ReactElement {
  return (
    <label htmlFor={p.htmlFor} className="text-small font-medium text-ink">
      {p.label}
      {p.required ? (
        <span aria-hidden="true" className="text-muted">
          {" "}
          *
        </span>
      ) : null}
    </label>
  );
}

function FieldMessages(p: {
  readonly hintText: string | undefined;
  readonly errorText: string | undefined;
  readonly hintId: string;
  readonly errorId: string;
}): ReactElement {
  return (
    <>
      {p.hintText !== undefined ? (
        <p id={p.hintId} className="m-0 text-small text-secondary [overflow-wrap:anywhere]">
          {p.hintText}
        </p>
      ) : null}
      {p.errorText !== undefined ? (
        <p id={p.errorId} role="alert" className="m-0 text-small text-[var(--facet-risk)] [overflow-wrap:anywhere]">
          {p.errorText}
        </p>
      ) : null}
    </>
  );
}

export function FormField(raw: UiFormFieldProps): ReactElement {
  const generatedId = useId();
  const { label, placeholder, hint, error, required, layout, className, children, ...rest } = raw;
  const hintText = trimmed(hint);
  const errorText = trimmed(error);
  const child = singleChild(children);
  const controlId = controlIdFor(rest.id, child, generatedId);
  const hintId = `${generatedId}-hint`;
  const errorId = `${generatedId}-error`;
  const describedBy = mergeDescribedBy(child, [hintText ? hintId : undefined, errorText ? errorId : undefined]);
  const extra = fieldExtraProps(child, controlId, placeholder, describedBy, errorText !== undefined);
  const control = child ? cloneElement(child, extra) : children;
  const { id: _id, ...wrapperRest } = rest;
  void _id;
  return (
    <div
      className={cn("ui-form-field", className)}
      data-field-layout={layout === "compact" ? "compact" : undefined}
      {...(wrapperRest as HTMLAttributes<HTMLDivElement>)}
    >
      <FieldLabelPart label={label} required={required} htmlFor={controlId} />
      {control}
      <FieldMessages hintText={hintText} errorText={errorText} hintId={hintId} errorId={errorId} />
    </div>
  );
}
