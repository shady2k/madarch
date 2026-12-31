import {
  isOperationErrorCode,
  readOperationValidationIssues,
  type OperationDescriptor,
} from "@madarch/contract-operations";

async function json<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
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

export async function invoke(operation: string, input: unknown, signal: AbortSignal): Promise<unknown> {
  if (operation === PAIRING_METADATA_OPERATION) {
    return json<unknown>("/.well-known/oauth-protected-resource", {
      method: "GET",
      cache: "no-store",
      headers: { accept: "application/json" },
      signal,
    });
  }
  if (PAIRING_LISTS.has(operation)) {
    return json<unknown>("/api/pairing/clients", { signal });
  }
  const pairingPath = PAIRING_ROUTES[operation];
  if (pairingPath) {
    return json<unknown>(pairingPath, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
      signal,
    });
  }
  const response = await json<{ value: unknown }>(`/api/operations/invoke?name=${encodeURIComponent(operation)}`, {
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
  const discovery = (await invoke("graph.types", {}, AbortSignal.timeout(10_000)).catch(() => null)) as {
    readonly types?: readonly CollectionType[];
  } | null;
  if (!Array.isArray(discovery?.types)) return descriptors;
  const types = new Map<string, CollectionType>(discovery.types.map((entry: CollectionType) => [entry.type, entry]));
  return descriptors.map((operation) => {
    if (!operation.collection || !operation.entityType) return operation;
    const type = types.get(operation.entityType);
    if (!type?.collection) return operation;
    return {
      ...operation,
      ...(type.entityKind && { entityKind: type.entityKind }),
      collection: { ...operation.collection, ...type.collection },
    };
  });
}

export function createDescriptorsLoader(): (options?: DescribeOptions) => Promise<OperationDescriptor[]> {
  let cachedDescriptors: Promise<OperationDescriptor[]> | null = null;
  return (options) => {
    if (options?.force || !cachedDescriptors) {
      const request = loadDescriptors().catch((err: unknown) => {
        if (cachedDescriptors === request) cachedDescriptors = null;
        throw err;
      });
      cachedDescriptors = request;
    }
    return cachedDescriptors;
  };
}
