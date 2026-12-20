export function hashHref(...path: string[]): string {
  return `#${path.map(encodeURIComponent).join("/")}`;
}

export function route(): string[] {
  return location.hash.slice(1).split("/").map(decodeURIComponent);
}

export function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function text(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined) return "—";
  return JSON.stringify(value, undefined, 2);
}
