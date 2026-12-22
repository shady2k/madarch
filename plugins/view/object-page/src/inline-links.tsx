import { useEffect, useState, type ReactNode } from "react";
import type { UiComponentContext } from "@madarch/contract-ui";
import { resolveTokens, type InlineLink } from "./inline-links-resolve.ts";
import { linkAbort } from "./link-abort.ts";

export type InlineLinkMap = ReadonlyMap<string, InlineLink>;

const EMPTY_LINKS: InlineLinkMap = new Map();
const REF_RE = /(?<![\w/:.-])([A-Z][A-Z0-9]*-\d+|[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)+)(?![\w/-])/g;
const MAX_TOKENS = 20;
const SKIP_LINK_FIELDS = new Set([
  "id",
  "entityType",
  "version",
  "createdAt",
  "created_at",
  "updatedAt",
  "updated_at",
  "updatedBy",
  "updated_by",
]);

const cleanToken = (raw: string): string => raw.replace(/[.,;:]+$/, "");
const isCandidate = (token: string): boolean =>
  token.length >= 3 && !token.includes("://") && !/^\d+(?:\/\d+)+$/.test(token);

function extractReferenceTokens(texts: readonly string[]): string[] {
  const found = new Set<string>();
  for (const text of texts) {
    for (const match of text.matchAll(REF_RE)) {
      const token = cleanToken(match[1] ?? "");
      if (isCandidate(token)) found.add(token);
      if (found.size >= MAX_TOKENS) return [...found];
    }
  }
  return [...found];
}

export function useInlineLinks(
  context: UiComponentContext,
  currentId: string,
  texts: readonly string[],
): InlineLinkMap {
  const [state, setState] = useState<{ readonly key: string; readonly links: InlineLinkMap }>({
    key: "",
    links: EMPTY_LINKS,
  });
  const { operations, invoke, signal } = context;
  const canRead = operations.some((op) => op.name === "graph.read");
  const tokens = canRead ? extractReferenceTokens(texts) : [];
  const key = tokens.length ? `${currentId}\0${tokens.join("\0")}` : "";
  useEffect(() => {
    if (!key) return;
    const linked = linkAbort(signal);
    void resolveTokens({ ...context, operations, invoke, signal }, tokens, currentId, linked.controller.signal).then(
      (links) => {
        if (linked.controller.signal.aborted) return;
        setState({ key, links });
      },
    );
    return linked.cleanup;
  }, [operations, invoke, signal, currentId, key]);
  return key && state.key === key ? state.links : EMPTY_LINKS;
}

function linkedAnchor(token: string, start: number, link: InlineLink): ReactNode {
  return (
    <a
      key={`${token}:${String(start)}`}
      href={link.href}
      title={link.title}
      className="text-ink underline underline-offset-2"
    >
      {token}
    </a>
  );
}

function appendLinkedMatch(
  text: string,
  match: RegExpMatchArray,
  links: InlineLinkMap,
  state: { cursor: number; parts: ReactNode[] },
): void {
  const start = match.index;
  const token = cleanToken(match[1] ?? "");
  const link = links.get(token);
  if (start === undefined || !link) return;
  if (start > state.cursor) state.parts.push(text.slice(state.cursor, start));
  state.parts.push(linkedAnchor(token, start, link));
  state.cursor = start + token.length;
}

export function renderLinkedText(text: string, links: InlineLinkMap = EMPTY_LINKS): ReactNode {
  if (!links.size) return text;
  const state: { cursor: number; parts: ReactNode[] } = { cursor: 0, parts: [] };
  for (const match of text.matchAll(REF_RE)) appendLinkedMatch(text, match, links, state);
  if (!state.parts.length) return text;
  if (state.cursor < text.length) state.parts.push(text.slice(state.cursor));
  return state.parts;
}

export function collectLinkableTexts(
  entity: Readonly<Record<string, unknown>>,
  skip: readonly (string | undefined)[],
  leadText?: string,
): string[] {
  const texts = leadText ? [leadText] : [];
  for (const [name, value] of Object.entries(entity)) {
    if (skip.includes(name) || SKIP_LINK_FIELDS.has(name) || typeof value !== "string") continue;
    texts.push(value);
  }
  return texts;
}

export function linkFieldItems<T extends { readonly value: string }>(items: readonly T[], links?: InlineLinkMap) {
  if (!links?.size) return items;
  return items.map((item) => ({ ...item, value: renderLinkedText(item.value, links) }));
}
