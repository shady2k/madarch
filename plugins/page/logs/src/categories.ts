import { record } from "@madarch/contract-ui";
import { t } from "./messages.ts";

export type EventCategory =
  | "entities"
  | "relations"
  | "auth"
  | "agents"
  | "fill"
  | "workspace"
  | "errors"
  | "background";

export const DEFAULT_ENABLED_CATEGORIES: readonly EventCategory[] = [
  "entities",
  "relations",
  "auth",
  "agents",
  "fill",
  "workspace",
  "errors",
];

export const ALL_CATEGORIES: readonly EventCategory[] = [...DEFAULT_ENABLED_CATEGORIES, "background"];

export const DEFAULT_CATEGORY_VALUE = DEFAULT_ENABLED_CATEGORIES.join(",");

const CATEGORY_LABELS: Readonly<Record<EventCategory, () => string>> = {
  entities: () => t("cat-entities"),
  relations: () => t("cat-relations"),
  auth: () => t("cat-auth"),
  agents: () => t("cat-agents"),
  fill: () => t("cat-fill"),
  workspace: () => t("cat-workspace"),
  errors: () => t("cat-errors"),
  background: () => t("cat-background"),
};

const ERROR_OUTCOMES = new Set(["failed", "denied", "rolled_back"]);
const RECEIPT_SUMMARY_RE = /^([a-z][a-z0-9_.-]*)\s*\(([a-z_]+)\)$/i;

export type ReceiptInfo = { readonly operation?: string; readonly outcome?: string };

const strOrUndef = (v: unknown) => (typeof v === "string" && v ? v : undefined);

function receiptFromSummary(summary?: string): ReceiptInfo | undefined {
  const match = summary ? RECEIPT_SUMMARY_RE.exec(summary.trim()) : null;
  return match?.[1] && match[2] ? { operation: match[1], outcome: match[2].toLowerCase() } : undefined;
}

export function parseReceipt(item: {
  readonly topic: string;
  readonly summary?: string;
  readonly payload?: unknown;
}): ReceiptInfo | undefined {
  if (item.topic !== "operation.receipt") return undefined;
  const p = record(item.payload);
  const [operation, outcome] = [strOrUndef(p?.operation), strOrUndef(p?.outcome)];
  if (!operation && !outcome) return receiptFromSummary(item.summary);
  return { ...(operation ? { operation } : {}), ...(outcome ? { outcome } : {}) };
}

const PREFIX_CATEGORY: readonly (readonly [string, EventCategory])[] = [
  ["auth.", "auth"],
  ["fill.", "fill"],
  ["workspace.", "workspace"],
  ["template.", "workspace"],
  ["translation.", "background"],
  ["automation.", "background"],
  ["agent.", "agents"],
  ["mcp.", "agents"],
  ["ai.", "agents"],
  ["cli.", "agents"],
];

const categoryByPrefix = (name: string): EventCategory | undefined =>
  PREFIX_CATEGORY.find(([prefix]) => name.startsWith(prefix))?.[1];

function isAgentPayload(payload: unknown): boolean {
  const p = record(payload);
  return p?.mode === "agent" || p?.actorType === "agent";
}

function isErrorEvent(receipt: ReceiptInfo | undefined, payload: unknown): boolean {
  const raw = receipt?.outcome ?? strOrUndef(record(payload)?.outcome);
  return Boolean(raw && ERROR_OUTCOMES.has(raw));
}

const TOPIC_CATEGORY: Readonly<Record<string, EventCategory>> = {
  "entity.created": "entities",
  "entity.updated": "entities",
  "entity.deleted": "entities",
  "relation.created": "relations",
  "relation.deleted": "relations",
  "graph.supported": "background",
  "graph.revoked": "background",
};

function classifyReceipt(operation: string, payload: unknown): EventCategory {
  return categoryByPrefix(operation) ?? (isAgentPayload(payload) ? "agents" : "background");
}

function classifyOrigin(item: {
  readonly topic: string;
  readonly audit?: { readonly via?: string; readonly actor?: { readonly kind?: string } };
}): EventCategory | undefined {
  if (item.audit?.actor?.kind === "agent") return "agents";
  if (item.audit?.via === "automation:manual" || item.topic === "automation.queued") return "workspace";
  return undefined;
}
export function classifyEvent(item: {
  readonly topic: string;
  readonly summary?: string;
  readonly payload?: unknown;
  readonly audit?: { readonly via?: string; readonly actor?: { readonly kind?: string } };
}): EventCategory {
  const receipt = parseReceipt(item);
  if (isErrorEvent(receipt, item.payload)) return "errors";
  const exact = TOPIC_CATEGORY[item.topic];
  if (exact) return exact;
  const origin = classifyOrigin(item);
  if (origin) return origin;
  if (receipt?.operation) return classifyReceipt(receipt.operation, item.payload);
  return categoryByPrefix(item.topic) ?? "background";
}

export function parseEnabledCategories(raw: string): Set<EventCategory> {
  const items = raw
    .split(",")
    .map((s) => s.trim())
    .filter((s): s is EventCategory => (ALL_CATEGORIES as readonly string[]).includes(s));
  return new Set(items);
}

export function categoryFacet() {
  return {
    id: "category",
    label: t("filter-category"),
    multi: true,
    allSelectedLabel: t("all-categories"),
    options: ALL_CATEGORIES.map((value) => ({ value, label: CATEGORY_LABELS[value]() })),
  };
}
