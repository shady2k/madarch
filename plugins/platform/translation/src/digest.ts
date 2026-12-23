import type { LocaleTag } from "./types.ts";

export async function sha256Hex(input: string): Promise<string> {
  const buffer = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function canonicalizeLocale(tag: string): LocaleTag {
  const trimmed = tag.trim();
  if (!trimmed) throw new Error("Invalid BCP 47 locale tag: empty");
  const canonical = Intl.getCanonicalLocales(trimmed)[0];
  if (!canonical) throw new Error(`Invalid BCP 47 locale tag: ${tag}`);
  return canonical;
}

export function sourceLanguage(tag: string): LocaleTag {
  try {
    return canonicalizeLocale(tag);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return tag; // Workspace settings also accept legacy BCP 47 tags outside Intl's subset.
  }
}
