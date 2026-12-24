export interface ParsedSection {
  readonly level: number;
  readonly heading: string;
  readonly lineStart: number;
  readonly lineEnd: number;
  readonly body: string;
}

export interface MarkdownAdrRules {
  readonly statuses: readonly string[];
  readonly defaultStatus: string;
  readonly defaultTags: readonly string[];
  readonly fields: {
    readonly identifier: string;
    readonly title: string;
    readonly status: string;
    readonly context: string;
    readonly decision: string;
    readonly consequences: string;
    readonly date: string;
    readonly tags: string;
  };
  readonly frontmatterKinds: readonly string[];
  readonly pathPattern: RegExp;
  readonly idPattern: RegExp;
  readonly titlePrefixPattern: RegExp;
  readonly statusLinePattern: RegExp;
  readonly statusAliases: Readonly<Record<string, string>>;
  readonly sectionPatterns: {
    readonly context: RegExp;
    readonly decision: RegExp;
    readonly consequences: RegExp;
  };
}

export interface ParsedMarkdown {
  readonly frontmatter: Readonly<Record<string, string>>;
  readonly identifier?: string;
  readonly status?: string;
  readonly title: string;
  readonly sections: readonly ParsedSection[];
  readonly body: string;
  readonly bodyStartLine: number;
  readonly isAdr: boolean;
}

function parseFmLine(data: Record<string, string>, trimmed: string): void {
  const colon = trimmed.indexOf(":");
  if (colon <= 0) return;
  const key = trimmed.slice(0, colon).trim().toLowerCase();
  const val = trimmed
    .slice(colon + 1)
    .trim()
    .replace(/^["']|["']$/g, "");
  if (key && val) data[key] = val;
}

function parseFrontmatter(lines: readonly string[]): { data: Record<string, string>; bodyStart: number } {
  const data: Record<string, string> = {};
  if ((lines[0] ?? "").trim() !== "---") return { data, bodyStart: 0 };
  for (let i = 1; i < lines.length; i += 1) {
    const trimmed = (lines[i] ?? "").trim();
    if (trimmed === "---") return { data, bodyStart: i + 1 };
    parseFmLine(data, trimmed);
  }
  return { data: {}, bodyStart: 0 };
}

function parseSections(lines: readonly string[], startIdx: number): ParsedSection[] {
  const headings: Array<{ level: number; heading: string; idx: number }> = [];
  let inFence = false;
  for (let i = startIdx; i < lines.length; i += 1) {
    const trimmed = (lines[i] ?? "").trim();
    if (trimmed.startsWith("```")) inFence = !inFence;
    if (inFence) continue;
    const m = /^(#{1,4})\s+(.+?)\s*#*\s*$/.exec(trimmed);
    if (m?.[1] && m[2]) headings.push({ level: m[1].length, heading: m[2].trim(), idx: i });
  }
  return headings.map((h, i) => {
    const nextIdx = headings[i + 1]?.idx ?? lines.length;
    const body = lines
      .slice(h.idx + 1, nextIdx)
      .join("\n")
      .trim();
    return { level: h.level, heading: h.heading, lineStart: h.idx + 1, lineEnd: Math.max(h.idx + 1, nextIdx), body };
  });
}

function baseTitle(relPath: string): string {
  return (relPath.split("/").pop() ?? relPath).replace(/\.(md|mdx)$/i, "");
}

function adrIdentifier(relPath: string, rules: MarkdownAdrRules): string | undefined {
  const hit = rules.idPattern.exec(relPath);
  return hit?.[1] ? `ADR-${hit[1].padStart(4, "0")}` : undefined;
}

function codeFenceMarker(line: string): string | undefined {
  return /^\s*(```|~~~)/.exec(line)?.[1];
}

function statusWord(line: string, rules: MarkdownAdrRules): string | undefined {
  const word = rules.statusLinePattern.exec(line)?.[1]?.toLowerCase();
  return word && Object.hasOwn(rules.statusAliases, word) ? rules.statusAliases[word] : undefined;
}

function parseStatusLine(lines: readonly string[], rules: MarkdownAdrRules): string | undefined {
  let fence: string | undefined;
  for (const line of lines) {
    const marker = codeFenceMarker(line);
    if (marker) {
      fence = fence === marker ? undefined : (fence ?? marker);
      continue;
    }
    if (fence) continue;
    const status = statusWord(line, rules);
    if (status) return status;
  }
  return undefined;
}

function adrIdentity(
  frontmatter: Readonly<Record<string, string>>,
  relPath: string,
  isAdr: boolean,
  lines: readonly string[],
  rules: MarkdownAdrRules,
): Pick<ParsedMarkdown, "identifier" | "status"> {
  if (!isAdr) return {};
  const identifier = frontmatter.identifier ?? adrIdentifier(relPath, rules);
  const status = frontmatter.status ?? parseStatusLine(lines, rules);
  return { ...(identifier ? { identifier } : {}), ...(status ? { status } : {}) };
}

function matchesAdr(
  frontmatter: Readonly<Record<string, string>>,
  relPath: string,
  title: string,
  rules: MarkdownAdrRules,
): boolean {
  const fmKinds = new Set(rules.frontmatterKinds.map((value) => value.toLowerCase()));
  return (
    (frontmatter.kind !== undefined && fmKinds.has(frontmatter.kind.toLowerCase())) ||
    (frontmatter.type !== undefined && fmKinds.has(frontmatter.type.toLowerCase())) ||
    rules.pathPattern.test(relPath) ||
    rules.titlePrefixPattern.test(title)
  );
}

export function parseMarkdown(relPath: string, content: string, adrRules?: MarkdownAdrRules): ParsedMarkdown {
  const lines = content.split("\n");
  const { data: frontmatter, bodyStart } = parseFrontmatter(lines);
  const sections = parseSections(lines, bodyStart);
  const title = frontmatter.title ?? sections.find((s) => s.level === 1)?.heading ?? baseTitle(relPath);
  const body = lines.slice(bodyStart).join("\n").trim();
  const isAdr = adrRules ? matchesAdr(frontmatter, relPath, title, adrRules) : false;
  return {
    frontmatter,
    ...(adrRules ? adrIdentity(frontmatter, relPath, isAdr, lines, adrRules) : {}),
    title,
    sections,
    body,
    bodyStartLine: bodyStart + 1,
    isAdr,
  };
}
