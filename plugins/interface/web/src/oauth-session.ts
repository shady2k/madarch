import type { Auth, AuthGrant } from "@madarch/contract-auth";
import { text } from "./oauth-params.ts";

const COOKIE = "madarch_session";

function cookieValue(cookie: string, name: string): string | undefined {
  for (const part of cookie.split(";")) {
    const trimmed = part.trim();
    const index = trimmed.indexOf("=");
    if (index <= 0 || trimmed.slice(0, index) !== name) continue;
    try {
      const value = decodeURIComponent(trimmed.slice(index + 1));
      if (text(value)) return value;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function sessionSecret(request: Request): string | undefined {
  const cookie = request.headers.get("cookie");
  return cookie ? cookieValue(cookie, COOKIE) : undefined;
}

function originSecure(origin: string | undefined): boolean | undefined {
  if (!origin) return undefined;
  try {
    return new URL(origin).protocol === "https:";
  } catch {
    return undefined;
  }
}

export function sessionCookie(request: Request, session: string, origin?: string): string {
  const secure = (originSecure(origin) ?? new URL(request.url).protocol === "https:") ? "; Secure" : "";
  return `${COOKIE}=${encodeURIComponent(session)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400${secure}`;
}

export async function browserGrantFor(secret: string, auth: Auth, signal: AbortSignal): Promise<AuthGrant | undefined> {
  try {
    const grant = await auth.authenticate(secret, "browser", signal);
    return grant && text(grant.principalId) ? grant : undefined;
  } catch {
    return undefined;
  }
}

export async function browserGrant(request: Request, auth: Auth): Promise<AuthGrant | undefined> {
  const secret = sessionSecret(request);
  return secret ? browserGrantFor(secret, auth, request.signal) : undefined;
}

export function redirectTarget(redirectUri: string, state: string | undefined, extra: Record<string, string>): string {
  const target = new URL(redirectUri);
  for (const [key, value] of Object.entries(extra)) target.searchParams.set(key, value);
  if (state !== undefined) target.searchParams.set("state", state);
  return target.toString();
}

export function backLocation(url: URL): string {
  return url.search ? `${url.pathname}${url.search}` : url.pathname;
}
