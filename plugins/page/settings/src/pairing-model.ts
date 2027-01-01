import { localization } from "@madarch/contract-i18n";
import type { UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { hasOperation, pairingOperation } from "./pairing-ops.ts";

export type PairingModelValue = object | string | number | boolean | bigint | symbol | null | undefined;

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

interface RawClient extends Record<string, PairingModelValue> {
  readonly id?: PairingModelValue;
  readonly name?: PairingModelValue;
  readonly actions?: PairingModelValue;
  readonly types?: PairingModelValue;
  readonly createdAt?: PairingModelValue;
  readonly expiresAt?: PairingModelValue;
  readonly lastUsedAt?: PairingModelValue;
  readonly revokedAt?: PairingModelValue;
  readonly adapter?: PairingModelValue;
  readonly agentId?: PairingModelValue;
  readonly clients?: PairingModelValue;
  readonly items?: PairingModelValue;
  readonly tokens?: PairingModelValue;
}
interface HttpError extends Record<string, PairingModelValue> {
  readonly status?: PairingModelValue;
}
const isRecord = (value: PairingModelValue): value is Readonly<Record<string, PairingModelValue>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const stringList = (value: PairingModelValue): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
const optionalString = (value: PairingModelValue): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined;
const nullableString = (value: PairingModelValue): string | null | undefined =>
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
function parseClient(value: PairingModelValue): PairingClient | undefined {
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

function rawList(value: PairingModelValue): PairingModelValue[] {
  if (Array.isArray(value)) return value as PairingModelValue[];
  if (!isRecord(value)) return [];
  const raw: RawClient = value;
  if (Array.isArray(raw.clients)) return raw.clients as PairingModelValue[];
  if (Array.isArray(raw.items)) return raw.items as PairingModelValue[];
  if (Array.isArray(raw.tokens)) return raw.tokens as PairingModelValue[];
  return [];
}

const active = (client: PairingClient): boolean => {
  if (client.revokedAt) return false;
  return !client.expiresAt || Date.parse(client.expiresAt) > Date.now();
};

function parseClients(raw: PairingModelValue): readonly PairingClient[] {
  return rawList(raw)
    .map(parseClient)
    .filter((client): client is PairingClient => client !== undefined)
    .filter(active);
}

type PairingClientContext = Pick<UiComponentContext, "operations" | "invoke" | "signal">;
export async function loadPairingClients(context: PairingClientContext): Promise<readonly PairingClient[]> {
  const opName = pairingOperation(context, "list");
  const raw = await context.invoke(opName, {}, context.signal);
  const clients = parseClients(raw as PairingModelValue);
  const alternate = opName === "auth.tokens.list" ? "pairing.clients" : "auth.tokens.list";
  if (clients.length || hasOperation(context, opName)) return clients;
  return parseClients((await context.invoke(alternate, {}, context.signal)) as PairingModelValue);
}

export function approvePairing(context: UiComponentContext, code: string, name: string): Promise<PairingModelValue> {
  return context.invoke(
    pairingOperation(context, "approve"),
    { code, name },
    context.signal,
  ) as Promise<PairingModelValue>;
}

export function rejectPairing(context: UiComponentContext, code: string): Promise<PairingModelValue> {
  return context.invoke(pairingOperation(context, "reject"), { code }, context.signal) as Promise<PairingModelValue>;
}

export function revokePairing(context: UiComponentContext, client: PairingClient): Promise<PairingModelValue> {
  const opName = pairingOperation(context, "revoke");
  const input = opName === "auth.tokens.revoke" ? { id: client.id } : { actorId: client.agentId ?? client.id };
  return context.invoke(opName, input, context.signal) as Promise<PairingModelValue>;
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

export function pairingErrorMessage(error: PairingModelValue): string {
  if (isRecord(error) && (error as HttpError).status === 404) return t("pairing-error-expired");
  return t("pairing-failed");
}
