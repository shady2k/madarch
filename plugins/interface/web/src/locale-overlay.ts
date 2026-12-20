export async function localeOverlay(file: string | undefined, headers: HeadersInit): Promise<Response> {
  if (!file) return Response.json({}, { headers });
  try {
    return Response.json(await Bun.file(file).json(), { headers });
  } catch {
    return Response.json({ error: "Locale overlay unavailable" }, { headers, status: 503 });
  }
}
