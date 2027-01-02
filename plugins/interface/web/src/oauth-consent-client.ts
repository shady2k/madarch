import { z } from "zod";
import type { JsonValue, JsonObject } from "@madarch/contract-ui";
import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { jsonObject } from "@madarch/contract-ui";
import type { OAuthConsentData } from "./oauth-consent-parts.tsx";

interface ConsentState {
  readonly data: OAuthConsentData | undefined;
  readonly error: string | undefined;
  readonly busy: boolean;
}

const str = (value: JsonValue | undefined): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined;
const list = (value: JsonValue | undefined): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

function normalizeConsent(raw: JsonObject): OAuthConsentData | undefined {
  const clientName = str(raw.clientName) ?? str(raw.client_name);
  const workspaceId = str(raw.workspaceId) ?? str(raw.workspace_id);
  const resource = str(raw.resource);
  if (!clientName || !workspaceId || !resource) return undefined;
  const principalId = str(raw.principalId) ?? str(raw.principal_id);
  return {
    clientName,
    workspaceId,
    resource,
    actions: list(raw.actions),
    types: list(raw.types),
    authenticated: raw.authenticated === true,
    ...(principalId ? { principalId } : {}),
  };
}

async function readPayload(response: Response): Promise<JsonObject | undefined> {
  try {
    return jsonObject(z.json().parse(await response.json()));
  } catch {
    return undefined;
  }
}

async function fetchConsent(
  signal: AbortSignal,
): Promise<{ readonly data?: OAuthConsentData; readonly error?: string }> {
  try {
    const response = await fetch(`/oauth/authorize${location.search}`, {
      headers: { accept: "application/json" },
      credentials: "same-origin",
      signal,
    });
    const body = await readPayload(response);
    if (!response.ok) return { error: typeof body?.error === "string" ? body.error : "invalid_request" };
    const data = body ? normalizeConsent(body) : undefined;
    return data ? { data } : { error: "invalid_request" };
  } catch {
    return { error: "network" };
  }
}

async function postConsent(body: JsonObject): Promise<{ redirect?: string; error?: string }> {
  try {
    const response = await fetch(`/oauth/authorize${location.search}`, {
      method: "POST",
      credentials: "same-origin",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const payload = await readPayload(response);
    if (!response.ok) return { error: typeof payload?.error === "string" ? payload.error : "invalid_request" };
    return typeof payload?.redirect === "string" ? { redirect: payload.redirect } : {};
  } catch {
    return { error: "network" };
  }
}

export function useConsentState(): {
  readonly state: ConsentState;
  readonly setState: Dispatch<SetStateAction<ConsentState>>;
  readonly load: (signal: AbortSignal) => Promise<void>;
} {
  const [state, setState] = useState<ConsentState>({ data: undefined, error: undefined, busy: false });
  const load = useCallback(async (signal: AbortSignal) => {
    const result = await fetchConsent(signal);
    if (signal.aborted) return;
    setState((prev) => ({
      ...prev,
      data: result.data ?? prev.data,
      error: result.data ? undefined : (result.error ?? prev.error),
      busy: false,
    }));
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => {
      controller.abort();
    };
  }, [load]);
  return { state, setState, load };
}

export function useConsentRun(
  setState: Dispatch<SetStateAction<ConsentState>>,
  load: (signal: AbortSignal) => Promise<void>,
): (payload: JsonObject) => Promise<void> {
  return useCallback(
    async (payload: JsonObject) => {
      setState((prev) => ({ ...prev, busy: true, error: undefined }));
      const result = await postConsent(payload);
      if (result.redirect) {
        location.assign(result.redirect);
        return;
      }
      if (result.error) {
        setState((prev) => ({ ...prev, busy: false, error: result.error }));
        return;
      }
      await load(new AbortController().signal);
    },
    [load, setState],
  );
}
