import { localization } from "@madarch/contract-i18n";
import type { UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { hasOperation, pairingOperation } from "./pairing-ops.ts";

export type PairingChannel = "cli" | "mcp";
export type PairingState = "default" | "confirm" | "approved" | "error";

export interface PairingClient {
  readonly id: string;
  readonly name: string;
  readonly actions: readonly string[];
  readonly types: readonly string[];
  readonly createdAt?: string;
  readonly expiresAt?: string;
  readonly lastUsedAt: string | null;
  readonly revokedAt?: string | null;
  readonly adapter?: string;
  readonly agentId?: string;
}

interface RawClient extends Record<string, unknown> {
  readonly id?: unknown;
  readonly name?: unknown;
  readonly actions?: unknown;
  readonly types?: unknown;
  readonly createdAt?: unknown;
  readonly expiresAt?: unknown;
  readonly lastUsedAt?: unknown;
  readonly revokedAt?: unknown;
  readonly adapter?: unknown;
  readonly agentId?: unknown;
  readonly clients?: unknown;
  readonly items?: unknown;
  readonly tokens?: unknown;
}
interface HttpError extends Record<string, unknown> {
  readonly status?: unknown;
}
const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const stringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
const optionalString = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined;
const nullableString = (value: unknown): string | null | undefined =>
  value === null || typeof value === "string" ? value : undefined;
interface OptionalFields {
  readonly createdAt?: string;
  readonly expiresAt?: string;
  readonly revokedAt?: string | null;
  readonly adapter?: string;
  readonly agentId?: string;
}
const optionalFields = (raw: RawClient): OptionalFields => {
  const createdAt = optionalString(raw.createdAt);
  const expiresAt = optionalString(raw.expiresAt);
  const adapter = optionalString(raw.adapter);
  const agentId = optionalString(raw.agentId);
  const revokedAt = nullableString(raw.revokedAt);
  return {
    ...(createdAt !== undefined ? { createdAt } : {}),
    ...(expiresAt !== undefined ? { expiresAt } : {}),
    ...(revokedAt !== undefined ? { revokedAt } : {}),
    ...(adapter !== undefined ? { adapter } : {}),
    ...(agentId !== undefined ? { agentId } : {}),
  };
};
function parseClient(value: unknown): PairingClient | undefined {
  if (!isRecord(value)) return undefined;
  const raw: RawClient = value;
  const id = optionalString(raw.id);
  const name = optionalString(raw.name);
  if (!id || !name) return undefined;
  const lastUsedAt = typeof raw.lastUsedAt === "string" ? raw.lastUsedAt : null;
  return {
    id,
    name,
    actions: stringList(raw.actions),
    types: stringList(raw.types),
    lastUsedAt,
    ...optionalFields(raw),
  };
}

function rawList(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (!isRecord(value)) return [];
  const raw: RawClient = value;
  if (Array.isArray(raw.clients)) return raw.clients;
  if (Array.isArray(raw.items)) return raw.items;
  if (Array.isArray(raw.tokens)) return raw.tokens;
  return [];
}

const active = (client: PairingClient): boolean => {
  if (client.revokedAt) return false;
  return !client.expiresAt || Date.parse(client.expiresAt) > Date.now();
};

function parseClients(raw: unknown): readonly PairingClient[] {
  return rawList(raw)
    .map(parseClient)
    .filter((client): client is PairingClient => client !== undefined)
    .filter(active);
}

type PairingClientContext = Pick<UiComponentContext, "operations" | "invoke" | "signal">;
export async function loadPairingClients(context: PairingClientContext): Promise<readonly PairingClient[]> {
  const opName = pairingOperation(context, "list");
  const raw = await context.invoke(opName, {}, context.signal);
  const clients = parseClients(raw);
  const alternate = opName === "auth.tokens.list" ? "pairing.clients" : "auth.tokens.list";
  if (clients.length || hasOperation(context, opName)) return clients;
  return parseClients(await context.invoke(alternate, {}, context.signal));
}

export function approvePairing(context: UiComponentContext, code: string, name: string): Promise<unknown> {
  return context.invoke(pairingOperation(context, "approve"), { code, name }, context.signal);
}

export function rejectPairing(context: UiComponentContext, code: string): Promise<unknown> {
  return context.invoke(pairingOperation(context, "reject"), { code }, context.signal);
}

export function revokePairing(context: UiComponentContext, client: PairingClient): Promise<unknown> {
  const opName = pairingOperation(context, "revoke");
  const input = opName === "auth.tokens.revoke" ? { id: client.id } : { actorId: client.agentId ?? client.id };
  return context.invoke(opName, input, context.signal);
}

export function originOf(): string {
  return typeof location === "undefined" ? "" : location.origin;
}

export function pairingClientType(client: PairingClient): string {
  if (client.adapter === "mcp") return "MCP stdio";
  if (client.adapter === "oauth") return "MCP OAuth";
  return "CLI";
}

export function pairingClientNew(client: PairingClient): boolean {
  if (client.lastUsedAt) return false;
  if (!client.createdAt) return true;
  const created = Date.parse(client.createdAt);
  return !Number.isNaN(created) && Date.now() - created < 24 * 60 * 60 * 1000;
}

export function pairingActionLabel(action: string): string {
  switch (action) {
    case "read":
      return t("pairing-action-read");
    case "create":
      return t("pairing-action-create");
    case "update":
      return t("pairing-action-update");
    case "delete":
      return t("pairing-action-delete");
    default:
      return action;
  }
}

export function formatLastUsed(value: string | null): string {
  if (!value) return t("pairing-never");
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(localization()?.language() || undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

export function pairingErrorMessage(error: unknown): string {
  if (isRecord(error) && (error as HttpError).status === 404) return t("pairing-error-expired");
  return t("pairing-failed");
}
