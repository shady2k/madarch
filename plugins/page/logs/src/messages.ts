import { record } from "@madarch/contract-ui";
import type { Via } from "@madarch/contract-audit";
import { messages, missingLabel } from "@madarch/contract-i18n";
import en from "../locales/en.json";
import ru from "../locales/ru.json";
import type { EventItem } from "./event-row.tsx";

type ReceiptEvent = Pick<EventItem, "topic" | "payload">;

export const t = messages("page.logs", { en, ru });
export const pageLocales = (key: "title" | "events-title") => ({ en: { title: en[key] }, ru: { title: ru[key] } });

const viaLabels = {
  web: () => t("via-web"),
  cli: () => t("via-cli"),
  mcp: () => t("via-mcp"),
  webhook: () => t("via-webhook"),
  system: () => t("via-system"),
  "automation:manual": () => t("via-automation:manual"),
  "automation:event": () => t("via-automation:event"),
  "automation:schedule": () => t("via-automation:schedule"),
} satisfies Record<Via, () => string>;
export const viaLabel = (value: string): string =>
  Object.hasOwn(viaLabels, value) ? viaLabels[value as keyof typeof viaLabels]() : t("via-unknown");

export const actorKindLabel = (value: string): string => {
  const key = `actor-kind-${value}`;
  return Object.hasOwn(en, key) ? t(key as keyof typeof en) : missingLabel("page.logs", key);
};

const outcomeLabels = {
  aborted: () => t("outcome-aborted"),
  committed: () => t("outcome-committed"),
  failed: () => t("outcome-failed"),
  denied: () => t("outcome-denied"),
  rolled_back: () => t("outcome-rolled_back"),
  unknown: () => t("outcome-unknown"),
  success: () => t("outcome-success"),
  succeeded: () => t("outcome-succeeded"),
  completed: () => t("outcome-completed"),
  error: () => t("outcome-error"),
  running: () => t("outcome-running"),
  partial: () => t("outcome-partial"),
  cancelled: () => t("outcome-cancelled"),
  skipped: () => t("outcome-skipped"),
  revoked: () => t("outcome-revoked"),
  queued: () => t("outcome-queued"),
} satisfies Record<string, () => string>;
export const outcomeLabel = (value: string): string =>
  Object.hasOwn(outcomeLabels, value)
    ? outcomeLabels[value as keyof typeof outcomeLabels]()
    : missingLabel("page.logs", `outcome-${value}`);

const responseLabels = {
  aborted: () => t("outcome-aborted"),
  validation: () => t("response-validation"),
  denied: () => t("response-denied"),
  internal: () => t("response-internal"),
  object: () => t("response-object"),
  array: () => t("response-array"),
  value: () => t("response-value"),
  empty: () => t("response-empty"),
};
export type ReceiptResponseDetail = {
  readonly label?: string;
  readonly code?: string;
  readonly message?: string;
};

const trimmedField = (value: string): string | undefined => value.trim() || undefined;

const responseKindLabel = (kind: string): string | undefined =>
  Object.hasOwn(responseLabels, kind) ? responseLabels[kind as keyof typeof responseLabels]() : undefined;

const DIAGNOSTIC_MESSAGE_KEYS: Readonly<Record<string, keyof typeof en>> = {
  "Component label does not fit inside its box": "diag-archify-label-overflow",
  "Invalid component geometry in Archify diagram": "diag-archify-geometry",
  "Invalid component size in Archify diagram": "diag-archify-size",
  "Header text does not fit inside ERD element": "diag-archify-header-capacity",
  "Attribute text does not fit inside ERD element": "diag-archify-attribute-capacity",
  "ERD domain could not be laid out": "diag-archify-domain-layout",
  "Repository evidence is not supported by diagram previews": "diag-archify-repo-evidence",
  "Archify renderer produced no output file": "diag-archify-no-output",
  "Archify renderer is unavailable": "diag-archify-unavailable",
  "Archify source must be a valid JSON object": "diag-archify-invalid-source",
  "Archify source is required": "diag-archify-source-required",
  "Archify rendering timed out": "diag-archify-timeout",
  "Archify rendering was aborted": "diag-archify-aborted",
  "Archify rendering failed": "diag-archify-failed",
};

const localizedDiagnosticMessage = (message: string | undefined): string | undefined => {
  if (!message) return undefined;
  const key = Object.hasOwn(DIAGNOSTIC_MESSAGE_KEYS, message) ? DIAGNOSTIC_MESSAGE_KEYS[message] : undefined;
  return key ? t(key) : message;
};

export function receiptResponseDetail(event: ReceiptEvent): ReceiptResponseDetail | undefined {
  if (event.topic !== "operation.receipt") return undefined;
  const response = record(record(event.payload)?.response);
  if (!response) return undefined;
  const { kind, code: rawCode, message: rawMessage } = response;
  const label = typeof kind === "string" ? responseKindLabel(kind) : undefined;
  const code = typeof rawCode === "string" ? trimmedField(rawCode) : undefined;
  const message = localizedDiagnosticMessage(typeof rawMessage === "string" ? trimmedField(rawMessage) : undefined);
  return responseDetail(label, code, message);
}

function responseDetail(label: string | undefined, code: string | undefined, message: string | undefined) {
  const detail: ReceiptResponseDetail = {
    ...(label ? { label } : {}),
    ...(code ? { code } : {}),
    ...(message ? { message } : {}),
  };
  return Object.keys(detail).length ? detail : undefined;
}

export function receiptResponseLabel(event: ReceiptEvent): string | undefined {
  return receiptResponseDetail(event)?.label;
}

export type ReceiptValidationIssue = {
  readonly path: string;
  readonly code: string;
  readonly expected?: string;
  readonly received?: string;
  readonly message: string;
  readonly fix: string;
};
const MAX_RECEIPT_ISSUES = 20;
const MAX_RECEIPT_TEXT = 240;
const receiptText = (value: unknown, max = MAX_RECEIPT_TEXT): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined;
function receiptIssue(raw: unknown): ReceiptValidationIssue | undefined {
  const issue = record(raw);
  if (!issue) return undefined;
  const fields = new Map(Object.entries(issue));
  const required = ["path", "code", "message", "fix"].map((key) => receiptText(fields.get(key)));
  if (required.some((value) => !value)) return undefined;
  const [path, code, message, fix] = required as [string, string, string, string];
  const expected = receiptText(fields.get("expected"), 80);
  const received = receiptText(fields.get("received"), 80);
  return {
    path,
    code,
    ...(expected ? { expected } : {}),
    ...(received ? { received } : {}),
    message,
    fix,
  };
}
export function receiptValidationIssues(event: ReceiptEvent): readonly ReceiptValidationIssue[] {
  if (event.topic !== "operation.receipt") return [];
  const response = record(record(event.payload)?.response);
  if (response?.kind !== "validation" || !Array.isArray(response.issues)) return [];
  const evidence = record(event.payload)?.operation === "graph.apply-evidence";
  return response.issues.slice(0, MAX_RECEIPT_ISSUES).flatMap((raw) => {
    const issue = receiptIssue(raw);
    if (!issue) return [];
    const key = `evidence-issue-${issue.code}`;
    if (!evidence || !Object.hasOwn(en, key)) return [issue];
    return [
      {
        ...issue,
        message: t(key as keyof typeof en),
        fix: t(`${key}-fix` as keyof typeof en),
      },
    ];
  });
}
