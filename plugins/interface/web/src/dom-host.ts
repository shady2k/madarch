import { hashHref } from "@madarch/contract-ui";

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
  node.href = hashHref(...path);
  return node;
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
