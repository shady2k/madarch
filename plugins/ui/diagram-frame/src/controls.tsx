import { useState, type ReactElement } from "react";
import { cn } from "@madarch/contract-ui";
import type * as Ui from "@madarch/contract-ui";
import { t } from "./messages.ts";

export type DiagramMode = "diagram" | "code";
export type DiagramEngineOption = NonNullable<Ui.UiDiagramFrameProps["engines"]>[number];

export function resolveEngines(props: Ui.UiDiagramFrameProps): readonly DiagramEngineOption[] {
  return props.engines && props.engines.length > 0
    ? props.engines
    : [{ id: props.format, label: props.format, format: props.format, source: props.source }];
}

export function resolveActiveEngine(
  engines: readonly DiagramEngineOption[],
  selectedId: string | undefined,
  fallback: DiagramEngineOption,
): DiagramEngineOption {
  return engines.find((item) => item.id === selectedId) ?? engines[0] ?? fallback;
}

interface SwitchProps {
  readonly context: Ui.UiComponentContext;
  readonly label: string;
  readonly value: string;
  readonly options: readonly { readonly value: string; readonly label: string; readonly disabled?: boolean }[];
  readonly onChange: (next: string) => void;
  readonly testId: string;
}

function SegmentedFallback({ context, label, value, options, onChange, testId }: SwitchProps): ReactElement {
  const Button = context.component<Ui.UiButtonProps>("ui.button");
  return (
    <div role="group" aria-label={label} data-testid={testId} className="inline-flex min-w-0 items-center gap-0.5">
      {options.map((option) => (
        <Button
          key={option.value}
          variant={option.value === value ? "outline" : "ghost"}
          size="sm"
          aria-pressed={option.value === value}
          {...(option.disabled === undefined ? {} : { disabled: option.disabled })}
          data-testid={`${testId}-${option.value}`}
          onClick={() => {
            onChange(option.value);
          }}
        >
          {option.label}
        </Button>
      ))}
    </div>
  );
}

export function SegmentedSwitch(props: SwitchProps): ReactElement {
  if (props.context.hasReactComponent?.("ui.segmented-choice") === true) {
    const Segmented = props.context.component<Ui.UiSegmentedChoiceProps>("ui.segmented-choice");
    return (
      <Segmented
        label={props.label}
        value={props.value}
        options={props.options}
        onChange={props.onChange}
        testId={props.testId}
        className="min-w-0"
      />
    );
  }
  return <SegmentedFallback {...props} />;
}

export function ToolbarDivider(): ReactElement {
  return (
    <span
      aria-hidden="true"
      data-testid="diagram-frame-divider"
      className="block h-4 w-px shrink-0 bg-[var(--border-strong)]"
    />
  );
}

function copyWithFallback(source: string): boolean {
  if (typeof document === "undefined") return false;
  const legacy: { execCommand?: (command: "copy") => boolean } = document;
  if (typeof legacy.execCommand !== "function") return false;
  const focused = document.activeElement;
  const textarea = document.createElement("textarea");
  textarea.value = source;
  textarea.setAttribute("readonly", "");
  textarea.className = "sr-only";
  document.body.appendChild(textarea);
  try {
    textarea.select();
    return legacy.execCommand("copy");
  } catch {
    return false;
  } finally {
    textarea.remove();
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
  }
}

export async function writeClipboardText(source: string): Promise<boolean> {
  const clipboard =
    typeof navigator !== "undefined" ? (navigator as { readonly clipboard?: Clipboard }).clipboard : undefined;
  if (clipboard && typeof clipboard.writeText === "function") {
    try {
      await clipboard.writeText(source);
      return true;
    } catch {
      // Plain HTTP or denied Clipboard API: try selection-based copy.
    }
  }
  return copyWithFallback(source);
}

export function downloadDiagramSvg(container: HTMLElement | null, title: string): boolean {
  const svg = container?.querySelector<SVGSVGElement>("svg");
  if (!svg || typeof XMLSerializer === "undefined" || typeof Blob === "undefined") return false;
  const serialized = new XMLSerializer().serializeToString(svg);
  const blob = new Blob([serialized], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  const slug = title
    .toLowerCase()
    .replaceAll(/[^a-z0-9а-яё_-]+/giu, "-")
    .replaceAll(/^-+|-+$/g, "");
  anchor.href = url;
  anchor.download = `${slug || "diagram"}.svg`;
  document.body.appendChild(anchor);
  try {
    anchor.click();
    return true;
  } finally {
    anchor.remove();
    URL.revokeObjectURL(url);
  }
}

function useCopyAction(source: string): { readonly copied: boolean; readonly copy: () => void } {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void writeClipboardText(source).then((ok) => {
      if (!ok) return;
      setCopied(true);
      window.setTimeout(() => {
        setCopied(false);
      }, 1500);
    });
  };
  return { copied, copy };
}

interface DiagramExportButtonProps {
  readonly context: Ui.UiComponentContext;
  readonly title: string;
  readonly source: string;
  readonly canExportSvg: boolean;
  readonly onExportSvg: () => void;
}

function renderExportMenuTrigger(context: Ui.UiComponentContext, title: string, label: string): ReactElement {
  const Button = context.component<Ui.UiButtonProps>("ui.button");
  const Icon = context.hasReactComponent?.("ui.icon") ? context.component<Ui.UiIconProps>("ui.icon") : undefined;
  return (
    <Button
      variant="ghost"
      size="sm"
      aria-label={`${t("export")} ${title}`}
      data-testid="diagram-export-trigger"
      className="px-2 sm:px-2.5"
    >
      {Icon ? <Icon name="download" size={14} className="sm:hidden" /> : null}
      <span className={Icon ? "hidden sm:inline" : undefined}>{label}</span>
    </Button>
  );
}

export function DiagramExportButton(p: DiagramExportButtonProps): ReactElement {
  const { copied, copy } = useCopyAction(p.source);
  const Button = p.context.component<Ui.UiButtonProps>("ui.button");
  const label = copied ? t("copied") : t("export");
  const copyLabel = copied ? t("copied") : t("copy-source");
  if (!p.context.hasReactComponent?.("ui.dropdown-menu")) {
    return (
      <Button variant="ghost" size="sm" data-testid="diagram-export-trigger" onClick={copy}>
        {copyLabel}
      </Button>
    );
  }
  const DropdownMenu = p.context.component<Ui.UiDropdownMenuProps>("ui.dropdown-menu");
  const items: Ui.UiDropdownMenuItem[] = [
    ...(p.canExportSvg ? [{ id: "svg", label: t("export-svg"), icon: "file-text" }] : []),
    { id: "copy", label: copyLabel, icon: "copy" },
  ];
  return (
    <DropdownMenu
      label={t("export")}
      triggerLabel={label}
      items={items}
      testId="diagram-export-menu"
      align="end"
      onSelect={(id) => {
        if (id === "svg") p.onExportSvg();
        else copy();
      }}
      trigger={renderExportMenuTrigger(p.context, p.title, label)}
    />
  );
}

function CopySourceButton({
  context,
  source,
}: {
  readonly context: Ui.UiComponentContext;
  readonly source: string;
}): ReactElement {
  const [copied, setCopied] = useState(false);
  const Button = context.component<Ui.UiButtonProps>("ui.button");
  const handleCopy = () => {
    void writeClipboardText(source).then((ok) => {
      if (!ok) return;
      setCopied(true);
      window.setTimeout(() => {
        setCopied(false);
      }, 1500);
    });
  };
  return (
    <Button variant="ghost" size="sm" data-testid="diagram-copy-source" onClick={handleCopy}>
      {copied ? t("copied") : t("copy-source")}
    </Button>
  );
}

export function DiagramCodePane({
  context,
  title,
  language,
  source,
}: {
  readonly context: Ui.UiComponentContext;
  readonly title: string;
  readonly language: string;
  readonly source: string;
}): ReactElement {
  const copyAction = <CopySourceButton context={context} source={source} />;
  if (context.hasReactComponent?.("ui.code-frame") === true) {
    const CodeFrame = context.component<Ui.UiCodeFrameProps>("ui.code-frame");
    return (
      <div className="min-w-0 p-2 sm:p-3" data-testid="diagram-code-pane">
        <CodeFrame title={title} language={language} source={source} lineNumbers actions={copyAction} />
      </div>
    );
  }
  return (
    <div className="min-w-0 p-2 sm:p-3" data-testid="diagram-code-pane">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="truncate font-mono text-meta text-muted">{language}</span>
        {copyAction}
      </div>
      <pre className="m-0 overflow-x-auto rounded-[var(--radius-card)] border border-line bg-[var(--surface-code)] p-3 font-mono text-code text-[var(--code-ink)]">
        <code>{source}</code>
      </pre>
    </div>
  );
}

interface ErrorPaneProps {
  readonly context: Ui.UiComponentContext;
  readonly message: string;
  readonly fallbackEngine?: DiagramEngineOption | undefined;
  readonly onRetry: () => void;
  readonly onOpenCode: () => void;
  readonly onSwitchEngine?: ((engineId: string) => void) | undefined;
}

function RecoveryActions({
  context,
  fallbackEngine,
  onRetry,
  onOpenCode,
  onSwitchEngine,
}: Omit<ErrorPaneProps, "message">): ReactElement {
  const Button = context.component<Ui.UiButtonProps>("ui.button");
  return (
    <div className="flex flex-wrap items-center justify-center gap-2">
      <Button variant="outline" size="sm" data-testid="diagram-retry" onClick={onRetry}>
        {t("retry")}
      </Button>
      <Button variant="ghost" size="sm" data-testid="diagram-open-code" onClick={onOpenCode}>
        {t("open-code")}
      </Button>
      {fallbackEngine && onSwitchEngine ? (
        <Button
          variant="ghost"
          size="sm"
          data-testid="diagram-switch-engine"
          onClick={() => {
            onSwitchEngine(fallbackEngine.id);
          }}
        >
          {t("switch-engine", { engine: fallbackEngine.label })}
        </Button>
      ) : null}
    </div>
  );
}

function ErrorDetails({
  context,
  detail,
}: {
  readonly context: Ui.UiComponentContext;
  readonly detail: string;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const Button = context.component<Ui.UiButtonProps>("ui.button");
  return (
    <div className="flex w-full flex-col items-center text-left" data-testid="diagram-error-details">
      <Button
        variant="ghost"
        size="sm"
        aria-expanded={open}
        className="text-meta text-muted"
        onClick={() => {
          setOpen((current) => !current);
        }}
      >
        {t("error-details")}
      </Button>
      {open ? (
        <pre className="mt-2 m-0 w-full max-h-36 overflow-auto whitespace-pre-wrap break-words rounded-[var(--radius-control)] border border-line bg-[var(--surface-code)] p-2 font-mono text-meta text-[var(--code-ink)]">
          {detail}
        </pre>
      ) : null}
    </div>
  );
}

function RecoveryCard({
  context,
  message,
  fallbackEngine,
  onRetry,
  onOpenCode,
  onSwitchEngine,
}: ErrorPaneProps): ReactElement {
  const detail = message.trim();
  return (
    <div
      data-testid="diagram-recovery-card"
      className="mx-auto flex w-full max-w-[30rem] flex-col items-center gap-3 rounded-[var(--radius-card)] border border-line bg-[var(--surface-subtle)] px-5 py-6 text-center"
    >
      <div className="flex min-w-0 flex-col gap-1">
        <p className="m-0 text-body font-semibold text-ink">{t("error-title")}</p>
        <p className="m-0 break-words text-small text-secondary">{t("error-fallback")}</p>
      </div>
      <RecoveryActions
        context={context}
        fallbackEngine={fallbackEngine}
        onRetry={onRetry}
        onOpenCode={onOpenCode}
        onSwitchEngine={onSwitchEngine}
      />
      {detail ? <ErrorDetails context={context} detail={detail} /> : null}
    </div>
  );
}

function ErrorNotice({
  context,
  message,
}: {
  readonly context: Ui.UiComponentContext;
  readonly message: string;
}): ReactElement {
  const text = message || t("error-fallback");
  if (context.hasReactComponent?.("ui.alert") === true) {
    const Alert = context.component<Ui.UiAlertProps>("ui.alert");
    return (
      <div data-testid="diagram-error-notice" className="min-w-0">
        <Alert variant="problem" role="alert">
          {text}
        </Alert>
      </div>
    );
  }
  return (
    <div
      role="alert"
      data-testid="diagram-error-notice"
      className={cn("rounded-[var(--radius-card)] border border-line bg-[var(--surface-subtle)] px-3 py-2 text-small")}
    >
      {text}
    </div>
  );
}

export function DiagramErrorPane(props: ErrorPaneProps): ReactElement {
  const usesToast = props.context.hasReactComponent?.("ui.toast") === true;
  return (
    <div className="flex min-w-0 flex-col gap-4 p-3 sm:p-5" data-testid="diagram-error-pane">
      {usesToast ? null : <ErrorNotice context={props.context} message={props.message} />}
      <RecoveryCard
        context={props.context}
        message={props.message}
        {...(props.fallbackEngine ? { fallbackEngine: props.fallbackEngine } : {})}
        onRetry={props.onRetry}
        onOpenCode={props.onOpenCode}
        {...(props.onSwitchEngine ? { onSwitchEngine: props.onSwitchEngine } : {})}
      />
    </div>
  );
}
