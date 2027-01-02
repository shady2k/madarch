import { localization } from "@madarch/contract-i18n";
import type { JsonValue, UiComponentContext } from "@madarch/contract-ui";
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

type Json = JsonValue | undefined;
type JsonObject = { readonly [key: string]: JsonValue };
const jsonObject = (value: Json): JsonObject | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as JsonObject) : undefined;
const stringList = (value: Json): string[] =>
  Array.isArray(value)
    ? (value as readonly JsonValue[]).filter((item): item is string => typeof item === "string")
    : [];
const optionalString = (value: Json): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined;
const nullableString = (value: Json): string | null | undefined =>
  value === null || typeof value === "string" ? value : undefined;
interface OptionalFields {
  readonly createdAt?: string;
  readonly expiresAt?: string;
  readonly revokedAt?: string | null;
  readonly adapter?: string;
  readonly agentId?: string;
}
const optionalFields = (raw: JsonObject): OptionalFields => {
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
function parseClient(value: Json): PairingClient | undefined {
  const raw = jsonObject(value);
  if (!raw) return undefined;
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

function rawList(value: Json): readonly JsonValue[] {
  if (Array.isArray(value)) return value as readonly JsonValue[];
  const raw = jsonObject(value);
  if (!raw) return [];
  for (const candidate of [raw.clients, raw.items, raw.tokens]) {
    if (Array.isArray(candidate)) return candidate as readonly JsonValue[];
  }
  return [];
}

const active = (client: PairingClient): boolean => {
  if (client.revokedAt) return false;
  return !client.expiresAt || Date.parse(client.expiresAt) > Date.now();
};

function parseClients(raw: Json): readonly PairingClient[] {
  return rawList(raw)
    .map(parseClient)
    .filter((client): client is PairingClient => client !== undefined)
    .filter(active);
}

type PairingClientContext = Pick<UiComponentContext, "operations" | "invoke" | "signal">;
export async function loadPairingClients(context: PairingClientContext): Promise<readonly PairingClient[]> {
  const opName = pairingOperation(context, "list");
  const raw = (await context.invoke(opName, {}, context.signal)) as Json;
  const clients = parseClients(raw);
  const alternate = opName === "auth.tokens.list" ? "pairing.clients" : "auth.tokens.list";
  if (clients.length || hasOperation(context, opName)) return clients;
  return parseClients((await context.invoke(alternate, {}, context.signal)) as Json);
}

export function approvePairing(context: UiComponentContext, code: string, name: string): Promise<Json> {
  return context.invoke(pairingOperation(context, "approve"), { code, name }, context.signal) as Promise<Json>;
}

export function rejectPairing(context: UiComponentContext, code: string): Promise<Json> {
  return context.invoke(pairingOperation(context, "reject"), { code }, context.signal) as Promise<Json>;
}

export function revokePairing(context: UiComponentContext, client: PairingClient): Promise<Json> {
  const opName = pairingOperation(context, "revoke");
  const input = opName === "auth.tokens.revoke" ? { id: client.id } : { actorId: client.agentId ?? client.id };
  return context.invoke(opName, input, context.signal) as Promise<Json>;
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
  if (typeof error === "object" && error !== null && "status" in error && error.status === 404) {
    return t("pairing-error-expired");
  }
  return t("pairing-failed");
}
