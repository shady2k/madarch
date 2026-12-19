import type { OperationDescriptor } from "@madarch/contract-operations";

export async function json<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  if (!response.ok) throw new Error(`Request failed (${String(response.status)}).`);
  return (await response.json()) as T;
}

export async function invoke(operation: string, input: unknown, signal: AbortSignal): Promise<unknown> {
  const response = await json<{ value: unknown }>(`/api/operations/invoke?name=${encodeURIComponent(operation)}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-madarch-request": "invoke" },
    body: JSON.stringify(input),
    signal,
  });
  return response.value;
}

export async function describe(): Promise<OperationDescriptor[]> {
  const names = await json<string[]>("/api/operations");
  return Promise.all(
    names.map((name) => json<OperationDescriptor>(`/api/operations/describe?name=${encodeURIComponent(name)}`)),
  );
}
