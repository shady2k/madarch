import { z } from "zod";
import { isLocaleOverlay } from "@madarch/contract-i18n";

export async function localeOverlay(file: string | undefined, headers: HeadersInit): Promise<Response> {
  if (!file) return Response.json({}, { headers });
  try {
    const value = z.json().parse(await Bun.file(file).json());
    if (isLocaleOverlay(value)) return Response.json(value, { headers });
  } catch {
    // A missing or unreadable overlay is handled like an invalid dictionary.
  }
  return Response.json({ error: "Locale overlay unavailable" }, { headers, status: 503 });
}
