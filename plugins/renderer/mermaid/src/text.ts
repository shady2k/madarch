export function mermaidText(text: string): string {
  return text.replace(/["&<>#|`%;{}\\\p{Cc}\p{Zl}\p{Zp}]/gu, (char) => `#${String(char.codePointAt(0))};`);
}

// Links are navigation only. Relative targets must stay within the application origin.
export function safeHref(href: string | undefined): string | undefined {
  if (!href || /[\s\\\p{Cc}]/u.test(href)) return undefined;
  return /^(?:\/(?!\/)|#|https?:\/\/[^/])/i.test(href) ? href : undefined;
}
