import type { ErdAttribute, ErdDocument, ErdRelationship } from "@madarch/contract-renderer";

function labelChar(char: string): string {
  if (char === '"') return "'";
  if (char === "\\") return "/";
  if (char === "%") return "％";
  const code = char.codePointAt(0) ?? 0;
  return code < 0x20 || code === 0x7f ? " " : char;
}

function labelText(text: string): string {
  let held = "";
  for (const char of text) held += labelChar(char);
  return held;
}

function leadingChar(char: string): boolean {
  const code = char.codePointAt(0) ?? 0;
  if (char === "*" || char === "_") return true;
  if (code >= 0x80) return char.trim() !== "";
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}

function isKeyWord(value: string): boolean {
  const lower = value.toLowerCase();
  return lower === "pk" || lower === "fk" || lower === "uk";
}

const isAsciiAlpha = (code: number): boolean => (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);

function wordChar(char: string): boolean {
  const code = char.codePointAt(0) ?? 0;
  if (code >= 0x80) return char.trim() !== "";
  return (code >= 0x30 && code <= 0x39) || isAsciiAlpha(code) || "_()[],.-".includes(char);
}

function word(text: string): string {
  let held = "";
  for (const char of text) held += wordChar(char) ? char : "_";
  if (held === "") return "_";
  return !leadingChar(held[0] ?? "") || isKeyWord(held) ? `_${held}` : held;
}

function ends(rel: ErdRelationship): string {
  const fromMany = rel.fromCardinality === "many";
  const toMany = rel.toCardinality === "many";
  const fromOpt = rel.fromOptional !== false;
  const toOpt = rel.toOptional !== false;
  const left = fromMany ? (fromOpt ? "}o" : "}|") : fromOpt ? "|o" : "||";
  const right = toMany ? (toOpt ? "o{" : "|{") : toOpt ? "o|" : "||";
  return `${left}--${right}`;
}

function keysOf(attribute: ErdAttribute): string {
  const names: string[] = [];
  for (const key of attribute.key ?? []) {
    const held = key.toUpperCase();
    if ((held === "PK" || held === "FK" || held === "UK") && !names.includes(held)) names.push(held);
  }
  return names.join(",");
}

function head(text: string): string {
  let held = "";
  for (const char of text.trim()) {
    if (char.trim() === "") break;
    held += char;
  }
  return held;
}

function attributeRow(attribute: ErdAttribute): string {
  const declared = attribute.type ?? "unknown";
  const type = word(head(declared));
  const name = word(attribute.name);
  const keys = keysOf(attribute);
  const parts: string[] = [];
  if (attribute.name !== name) parts.push(attribute.name);
  if (declared !== type) parts.push(declared);
  const comment = parts.length === 0 ? "" : ` "${labelText(parts.join(" · "))}"`;
  return `    ${type} ${name}${keys === "" ? "" : ` ${keys}`}${comment}`;
}

export function erdMermaid(document: ErdDocument): string {
  const lines: string[] = ["erDiagram"];
  for (const entity of document.entities) {
    const token = word(entity.id);
    const label = labelText(entity.label);
    lines.push(`  ${token} [ "${label === "" ? token : label}" ] {`);
    for (const attribute of entity.attributes) lines.push(attributeRow(attribute));
    lines.push("  }");
  }
  for (const rel of document.relationships) {
    lines.push(`  ${word(rel.from)} ${ends(rel)} ${word(rel.to)} : "${labelText(rel.label ?? "")}"`);
  }
  return `${lines.join("\n")}\n`;
}
