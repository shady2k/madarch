export function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  content?: string,
  className?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (content !== undefined) node.textContent = content;
  if (className) node.className = className;
  return node;
}

export function link(label: string, ...path: string[]): HTMLAnchorElement {
  const node = element("a", label);
  node.href = "#" + path.map(encodeURIComponent).join("/");
  return node;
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

export function alert(message: string): HTMLElement {
  const node = element("p", message);
  node.setAttribute("role", "alert");
  return node;
}

export function mount(selector: string): Element {
  const node = document.querySelector(selector);
  if (!node) throw new Error(`Missing ${selector}`);
  return node;
}
