import type { ErdAttribute, ErdDocument, ErdRelationship } from "@madarch/contract-renderer";

const ERD_LABEL_CHAR: Readonly<Record<string, string>> = { '"': "'", "\\": "/", "%": "％" };

function labelText(text: string): string {
  return text.replace(/["\\%\p{Cc}]/gu, (char) => ERD_LABEL_CHAR[char] ?? " ");
}

function wordChar(char: string): boolean {
  return /^[a-z0-9_()[\],.-]$/i.test(char) || (char.charCodeAt(0) >= 128 && char.trim() !== "");
}

function word(text: string): string {
  let held = "";
  for (const char of text) held += wordChar(char) ? char : "_";
  if (held === "") return "_";
  const initial = held.charAt(0);
  const startsWord = /^[a-z*_]$/i.test(initial) || initial.charCodeAt(0) >= 128;
  return !startsWord || /^(pk|fk|uk)$/i.test(held) ? `_${held}` : held;
}

function ends(rel: ErdRelationship): string {
  const left = rel.fromOptional === false ? { one: "||", many: "}|" } : { one: "|o", many: "}o" };
  const right = rel.toOptional === false ? { one: "||", many: "|{" } : { one: "o|", many: "o{" };
  return `${left[rel.fromCardinality ?? "one"]}--${right[rel.toCardinality ?? "one"]}`;
}

function keysOf(attribute: ErdAttribute): string {
  const keys = (attribute.key ?? []).map((key) => key.toUpperCase()).filter((key) => /^(PK|FK|UK)$/.test(key));
  return [...new Set(keys)].join(",");
}

const nullableLabel = (attribute: ErdAttribute) => (attribute.nullable ? "NULL" : "");

function attributeRow(attribute: ErdAttribute): string {
  const declared = attribute.type ?? "unknown";
  const type = word(/^\S*/u.exec(declared.trim())?.[0] ?? "");
  const name = word(attribute.name);
  const keys = keysOf(attribute);
  const parts = [
    attribute.name !== name ? attribute.name : "",
    declared !== type ? declared : "",
    nullableLabel(attribute),
  ].filter(Boolean);
  const comment = parts.length === 0 ? "" : ` "${labelText(parts.join(" · "))}"`;
  return `    ${type} ${name}${keys === "" ? "" : ` ${keys}`}${comment}`;
}

export function erdMermaid(erd: ErdDocument): string {
  const lines: string[] = ["erDiagram"];
  for (const entity of erd.entities) {
    const token = word(entity.id);
    const label = labelText(entity.label);
    lines.push(`  ${token} [ "${label === "" ? token : label}" ] {`);
    for (const attribute of entity.attributes) lines.push(attributeRow(attribute));
    lines.push("  }");
  }
  for (const rel of erd.relationships) {
    lines.push(`  ${word(rel.from)} ${ends(rel)} ${word(rel.to)} : "${labelText(rel.label ?? "")}"`);
  }
  return `${lines.join("\n")}\n`;
}
