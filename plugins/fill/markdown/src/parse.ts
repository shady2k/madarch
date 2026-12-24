export interface ParsedSection {
  readonly level: number;
  readonly heading: string;
  readonly lineStart: number;
  readonly lineEnd: number;
  readonly body: string;
}

export interface ParsedGlossaryTerm {
  readonly name: string;
  readonly definition: string;
  readonly lineStart: number;
  readonly lineEnd: number;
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
  readonly glossaryTerms: readonly ParsedGlossaryTerm[];
}

const ADR_PATH_RE = /(^|\/)(adrs?|decisions)\/|\badr-\d+/i;
const ADR_ID_RE = /(?:^|\/)adr[-_ ]?(\d+)\.(?:md|mdx)$/i;
const STATUS_LINE_RE = /^\s*\*\*\s*(?:статус|status)\s*:?\s*(?:\*\*)?\s*:?\s*([\p{L}-]+)/iu;
const STATUS_WORDS: Readonly<Record<string, string>> = {
  accepted: "accepted",
  принято: "accepted",
  proposed: "proposed",
  предложено: "proposed",
  superseded: "superseded",
  заменено: "superseded",
  deprecated: "deprecated",
  устарело: "deprecated",
  rejected: "rejected",
  отклонено: "rejected",
};
const GLOSSARY_PATH_RE = /(^|\/)glossary([./-]|$)/i;
const GLOSSARY_HEAD_RE = /^(glossary|глоссарий|термины)\b/i;
const BULLET_TERM_RE = /^[-*]\s+\*\*([^*]+)\*\*\s*(?:[:—–-]\s+)(.+)$/;
const TABLE_ROW_RE = /^\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|$/;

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

function parseBulletTerm(trimmed: string, lineNo: number): ParsedGlossaryTerm | null {
  const hit = BULLET_TERM_RE.exec(trimmed);
  return hit?.[1] && hit[2]
    ? { name: hit[1].trim(), definition: hit[2].trim(), lineStart: lineNo, lineEnd: lineNo }
    : null;
}

function parseTableTerm(trimmed: string, lineNo: number): ParsedGlossaryTerm | null {
  const row = TABLE_ROW_RE.exec(trimmed);
  if (!row?.[1] || !row[2]) return null;
  const name = row[1].replace(/\*\*/g, "").trim();
  const definition = row[2].trim();
  const skip = !name || !definition || /^(term|термин)$/i.test(name) || /^:?-{2,}:?$/.test(name);
  return skip ? null : { name, definition, lineStart: lineNo, lineEnd: lineNo };
}

const parseTermLine = (trimmed: string, lineNo: number): ParsedGlossaryTerm | null =>
  parseBulletTerm(trimmed, lineNo) ?? parseTableTerm(trimmed, lineNo);

function extractLineTerms(lines: readonly string[], startIdx: number, endIdx: number): ParsedGlossaryTerm[] {
  const out: ParsedGlossaryTerm[] = [];
  for (let i = startIdx; i < endIdx; i += 1) {
    const term = parseTermLine((lines[i] ?? "").trim(), i + 1);
    if (term) out.push(term);
  }
  return out;
}

function headingTerm(section: ParsedSection): ParsedGlossaryTerm | null {
  if (section.level < 2 || GLOSSARY_HEAD_RE.test(section.heading)) return null;
  const firstPara = section.body.split(/\n\s*\n/)[0]?.trim() ?? "";
  if (!firstPara || firstPara.startsWith("|") || firstPara.startsWith("- **")) return null;
  return { name: section.heading, definition: firstPara, lineStart: section.lineStart, lineEnd: section.lineEnd };
}

function extractGlossaryTerms(
  relPath: string,
  fm: Readonly<Record<string, string>>,
  lines: readonly string[],
  bodyStart: number,
  sections: readonly ParsedSection[],
): ParsedGlossaryTerm[] {
  const isDoc = GLOSSARY_PATH_RE.test(relPath) || fm.kind === "glossary" || fm.type === "glossary";
  const fromHeadings = sections.flatMap((s) => {
    const hit = headingTerm(s);
    return hit ? [hit] : [];
  });
  const fromDoc = isDoc ? [...extractLineTerms(lines, bodyStart, lines.length), ...fromHeadings] : [];
  const fromSec = sections
    .filter((s) => GLOSSARY_HEAD_RE.test(s.heading))
    .flatMap((s) => extractLineTerms(lines, s.lineStart, s.lineEnd));
  const seen = new Set<string>();
  return [...fromDoc, ...fromSec].filter((t) => {
    const key = t.name.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function baseTitle(relPath: string): string {
  return (relPath.split("/").pop() ?? relPath).replace(/\.(md|mdx)$/i, "");
}

function adrIdentifier(relPath: string): string | undefined {
  const hit = ADR_ID_RE.exec(relPath);
  return hit?.[1] ? `ADR-${hit[1].padStart(4, "0")}` : undefined;
}

function codeFenceMarker(line: string): string | undefined {
  return /^\s*(```|~~~)/.exec(line)?.[1];
}

function statusWord(line: string): string | undefined {
  const word = STATUS_LINE_RE.exec(line)?.[1]?.toLowerCase();
  return word && Object.hasOwn(STATUS_WORDS, word) ? STATUS_WORDS[word] : undefined;
}

function parseStatusLine(lines: readonly string[]): string | undefined {
  let fence: string | undefined;
  for (const line of lines) {
    const marker = codeFenceMarker(line);
    if (marker) {
      fence = fence === marker ? undefined : (fence ?? marker);
      continue;
    }
    if (fence) continue;
    const status = statusWord(line);
    if (status) return status;
  }
  return undefined;
}

function adrIdentity(
  frontmatter: Readonly<Record<string, string>>,
  relPath: string,
  isAdr: boolean,
  lines: readonly string[],
): Pick<ParsedMarkdown, "identifier" | "status"> {
  if (!isAdr) return {};
  const identifier = frontmatter.identifier ?? adrIdentifier(relPath);
  const status = frontmatter.status ?? parseStatusLine(lines);
  return { ...(identifier ? { identifier } : {}), ...(status ? { status } : {}) };
}

export function parseMarkdown(relPath: string, content: string): ParsedMarkdown {
  const lines = content.split("\n");
  const { data: frontmatter, bodyStart } = parseFrontmatter(lines);
  const sections = parseSections(lines, bodyStart);
  const title = frontmatter.title ?? sections.find((s) => s.level === 1)?.heading ?? baseTitle(relPath);
  const body = lines.slice(bodyStart).join("\n").trim();
  const isAdr =
    frontmatter.kind === "adr" || frontmatter.type === "adr" || ADR_PATH_RE.test(relPath) || /^ADR[- ]\d+/i.test(title);
  const glossaryTerms = extractGlossaryTerms(relPath, frontmatter, lines, bodyStart, sections);
  return {
    frontmatter,
    ...adrIdentity(frontmatter, relPath, isAdr, lines),
    title,
    sections,
    body,
    bodyStartLine: bodyStart + 1,
    isAdr,
    glossaryTerms,
  };
}
