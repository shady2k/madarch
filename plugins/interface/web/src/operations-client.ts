import type { JsonValue } from "@madarch/contract-queue";
import {
  isOperationErrorCode,
  readOperationValidationIssues,
  type OperationDescriptor,
} from "@madarch/contract-operations";

async function json<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as JsonValue;
    const code = body && typeof body === "object" && "code" in body ? body.code : undefined;
    const issues = readOperationValidationIssues(body);
    const validationMessage = issues
      ? `Invalid input: ${[...new Set(issues.map((issue) => issue.message))].join("; ")}`
      : `Request failed (${String(response.status)}).`;
    throw Object.assign(new Error(validationMessage), {
      status: response.status,
      ...(isOperationErrorCode(code) && { code }),
      ...(issues && { issues }),
    });
  }
  return (await response.json()) as T;
}

const PAIRING_ROUTES: Readonly<Record<string, string>> = {
  "pairing.approve": "/api/pairing/approve",
  "pairing.reject": "/api/pairing/reject",
  "pairing.revoke": "/api/pairing/revoke",
  "auth.pairing.approve": "/api/pairing/approve",
  "auth.pairing.reject": "/api/pairing/reject",
  "auth.tokens.revoke": "/api/pairing/revoke",
  "auth.pairing.hint": "/api/pairing/hint",
  "pairing.hint": "/api/pairing/hint",
};
const PAIRING_LISTS = new Set(["pairing.clients", "auth.tokens.list"]);
const PAIRING_METADATA_OPERATION = "pairing.oauth-protected-resource";

export async function invoke(operation: string, input: unknown, signal: AbortSignal): Promise<JsonValue | undefined> {
  if (operation === PAIRING_METADATA_OPERATION) {
    return json<JsonValue>("/.well-known/oauth-protected-resource", {
      method: "GET",
      cache: "no-store",
      headers: { accept: "application/json" },
      signal,
    });
  }
  if (PAIRING_LISTS.has(operation)) {
    return json<JsonValue>("/api/pairing/clients", { signal });
  }
  const pairingPath = PAIRING_ROUTES[operation];
  if (pairingPath) {
    return json<JsonValue>(pairingPath, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
      signal,
    });
  }
  const response = await json<{ value?: JsonValue }>(`/api/operations/invoke?name=${encodeURIComponent(operation)}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-madarch-request": "invoke" },
    body: JSON.stringify(input),
    signal,
  });
  return response.value;
}

type DescribeOptions = { readonly force?: boolean };
type CollectionType = {
  readonly type: string;
  readonly entityKind?: string;
  readonly collection?: NonNullable<OperationDescriptor["collection"]>;
};

async function loadDescriptors(): Promise<OperationDescriptor[]> {
  const descriptors = await json<OperationDescriptor[]>("/api/operations?include=descriptors");
  if (!descriptors.some(({ name }) => name === "graph.types")) return descriptors;
  const discovery = (await invoke("graph.types", {}, AbortSignal.timeout(10_000))) as {
    readonly types?: readonly CollectionType[];
  } | null;
  if (!Array.isArray(discovery?.types)) {
    throw new Error("Invalid graph.types discovery response.");
  }
  const collections = discovery.types.flatMap((type: CollectionType): OperationDescriptor[] => {
    if (!type.collection || !type.entityKind) return [];
    const name = `${type.type}.list`;
    if (descriptors.some((op) => op.name === name)) return [];
    return [
      {
        name,
        owner: type.type,
        description: type.collection.label,
        entityType: type.type,
        entityKind: type.entityKind,
        collection: type.collection,
      },
    ];
  });
  return [...descriptors, ...collections];
}

export function createDescriptorsLoader(): (options?: DescribeOptions) => Promise<OperationDescriptor[]> {
  let activeRequest: Promise<OperationDescriptor[]> | undefined;
  let cachedDescriptors: Promise<OperationDescriptor[]> | null = null;
  return (options) => {
    if (options?.force || !cachedDescriptors) {
      const request = loadDescriptors();
      cachedDescriptors = (async () => {
        try {
          return await request;
        } catch (err) {
          if (activeRequest === request) cachedDescriptors = null;
          throw err;
        }
      })();
      activeRequest = request;
    }
    return cachedDescriptors;
  };
}
