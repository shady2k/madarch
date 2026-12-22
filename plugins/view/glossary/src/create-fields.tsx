import type { ReactElement } from "react";
import type {
  UiButtonProps,
  UiComponentContext,
  UiFieldLabelProps,
  UiInputProps,
  UiTextareaProps,
} from "@madarch/contract-ui";
import { ownerFieldLabel, t, type FieldOwner } from "./messages.ts";
import { statusLabel, type FieldRule, type GlossaryEnv } from "./model.ts";

export type DraftState = Record<string, string>;

function FacetChoice(p: {
  readonly context: UiComponentContext;
  readonly label: string;
  readonly values: readonly string[];
  readonly selected: string;
  readonly descriptor?: FieldOwner | undefined;
  readonly onChange: (next: string) => void;
}): ReactElement {
  const Button = p.context.component<UiButtonProps>("ui.button");
  const FieldLabel = p.context.component<UiFieldLabelProps>("ui.field-label");
  return (
    <div className="grid gap-1">
      <FieldLabel block small muted>
        {p.label}
      </FieldLabel>
      <div className="flex flex-wrap items-center gap-1.5">
        {p.values.map((value) => (
          <Button
            key={value}
            variant={p.selected === value ? "outline" : "ghost"}
            size="sm"
            aria-pressed={p.selected === value}
            {...(p.selected === value && { className: "bg-[var(--surface-active)] text-ink" })}
            onClick={() => {
              p.onChange(value);
            }}
          >
            {statusLabel(value, p.descriptor)}
          </Button>
        ))}
      </div>
    </div>
  );
}

function TextControl(p: {
  readonly env: GlossaryEnv;
  readonly name: string;
  readonly rule: FieldRule;
  readonly value: string;
  readonly onChange: (v: string) => void;
}) {
  const [Textarea, Input] = [
    p.env.context.component<UiTextareaProps>("ui.textarea"),
    p.env.context.component<UiInputProps>("ui.input"),
  ];
  const ph = p.rule.type === "text-list" ? { placeholder: t("list-placeholder") } : {};
  const onChange = (e: { target: { value: string } }) => {
    p.onChange(e.target.value);
  };
  return p.name === p.env.schema?.summaryField ? (
    <Textarea value={p.value} onChange={onChange} />
  ) : (
    <Input value={p.value} {...ph} onChange={onChange} />
  );
}
function FieldInput(p: {
  readonly env: GlossaryEnv;
  readonly name: string;
  readonly rule: FieldRule;
  readonly value: string;
  readonly onChange: (v: string) => void;
}): ReactElement {
  const FieldLabel = p.env.context.component<UiFieldLabelProps>("ui.field-label");
  const label = ownerFieldLabel(p.name, p.env.descriptor);
  if (p.rule.values?.length)
    return (
      <FacetChoice
        context={p.env.context}
        label={label}
        values={p.rule.values}
        selected={p.value}
        descriptor={p.env.descriptor}
        onChange={p.onChange}
      />
    );
  return (
    <FieldLabel stacked small>
      <span>{label}</span>
      <TextControl {...p} />
    </FieldLabel>
  );
}

export function CreateFields(p: {
  readonly env: GlossaryEnv;
  readonly draft: DraftState;
  readonly onPatch: (n: string, v: string) => void;
}): ReactElement {
  return (
    <>
      {(p.env.schema?.fields ?? []).map(([name]) => (
        <FieldInput
          key={name}
          env={p.env}
          name={name}
          rule={p.env.schema?.rules[name] ?? { type: "text" }}
          value={p.draft[name] ?? ""}
          onChange={(v) => {
            p.onPatch(name, v);
          }}
        />
      ))}
    </>
  );
}
