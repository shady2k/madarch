import { hashHref } from "@madarch/contract-ui";

export function goHash(href: string): void {
  const target = href === hashHref() ? "" : href;
  if (location.hash !== target) location.hash = target;
  window.dispatchEvent(new Event("hashchange"));
}
