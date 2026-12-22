export const platformTokenCases = [
  [
    "interface/web/src/platform-assets.ts",
    'const RESERVED = new Set(["class"]); function collectObjectKeys(key: string) { return !RESERVED.has(key); }',
    "class",
    [["ui-ownership/field", "class"]],
  ],
  [
    "interface/webhooks/src/inbound-rules.ts",
    'export const FORBIDDEN_KEYS = new Set(["role"]);',
    "role",
    [["ui-ownership/field", "role"]],
  ],
  [
    "ui/button/src/styles.ts",
    'const DISPLAY_TOKENS = new Set(["grid", "block", "flex"]);',
    "block",
    [
      ["ui-ownership/dictionary", "block"],
      ["ui-ownership/field", "block"],
    ],
  ],
] as const;

export const enumerationNegatives = [
  [
    "view/a/shorthand-keys.ts",
    "const milestone = 1; const labels = {milestone, other: 2}; Object.keys(labels);",
    "dictionary",
    "milestone",
  ],
  ["interface/web/domain-kind.ts", "declare const entity: Record<string, unknown>; entity.kind;", "field", "kind"],
  [
    "ui/card/src/domain-content.ts",
    "declare const entity: Record<string, unknown>; entity.content;",
    "field",
    "content",
  ],
  ["nav/sidebar/list.ts", 'const ids = ["milestone", "task"];', "entity", "milestone"],
  ["view/a/set.ts", 'const key = "milestone"; new Set([key]);', "dictionary", "milestone"],
  ["view/a/global-set.ts", 'const members = ["body"] as const; new globalThis.Set(members);', "field", "body"],
  [
    "view/a/global-map.ts",
    'const entries = [["task", 1]] as const; new globalThis.Map(entries);',
    "dictionary",
    "task",
  ],
  ["view/a/has.ts", 'declare const keys: ReadonlySet<string>; const k = "body"; keys.has(k);', "field", "body"],
  ["view/a/set-relation.ts", 'const keys = new Set(["partOf"]);', "relation", "partOf"],
  ["view/a/set-operation.ts", 'const keys = new Set(["nebulon.curate"]);', "operation", "nebulon.curate"],
  ["view/a/includes.ts", 'declare const kind: string; ["milestone"].includes(kind);', "entity", "milestone"],
  ["view/a/includes-target.ts", 'declare const keys: string[]; keys.includes("milestone");', "entity", "milestone"],
  ["view/a/some.ts", 'declare const keys: string[]; keys.some((type) => type === "milestone");', "entity", "milestone"],
  ["view/a/find.ts", 'declare const keys: string[]; keys.find((entity) => entity === "task");', "entity", "task"],
  ["view/a/iter.ts", 'for (const id of ["milestone", "task"] as const) void id;', "entity", "task"],
  ["view/a/keys.ts", "for (const id of Object.keys({milestone: 1, task: 2})) void id;", "dictionary", "task"],
  [
    "view/a/lookup.ts",
    'const value = {["milestone"]: 1}; declare const k: keyof typeof value; value[k];',
    "dictionary",
    "milestone",
  ],
  [
    "view/a/regex.ts",
    "declare const k: string; const r = /^(milestone|task)$/i; r.test(k);",
    "entity-pattern",
    "/^(milestone|task)$/i",
  ],
  ["view/a/switch.ts", 'declare const x: string; switch (x) { case "milestone": break; }', "entity", "milestone"],
  [
    "view/a/compare.ts",
    'declare const row: { type: string }; const {type: local} = row; local === "task";',
    "entity",
    "task",
  ],
  [
    "view/a/actors.ts",
    "declare const p: { entity: Readonly<Record<string, unknown>> }; const {actors: people} = p.entity;",
    "field",
    "actors",
  ],
  [
    "view/a/participants.ts",
    "declare const p: { entity: Readonly<Record<string, unknown>> }; const {participants} = p.entity;",
    "field",
    "participants",
  ],
  [
    "view/a/steps.ts",
    "declare const p: { entity: Readonly<Record<string, unknown>> }; const {steps} = p.entity;",
    "field",
    "steps",
  ],
  ["view/a/done.ts", 'const DONE_STATUSES = new Set(["completed", "done"]);', "status", "done"],
  ["view/a/risk.ts", 'const RISK_STATUSES = new Set(["blocked", "failed"]);', "status", "blocked"],
  ["view/a/multiline.ts", 'const MULTILINE = new Set(["body"]);', "field", "body"],
  ["view/a/block-entity-type.ts", 'declare const entityType: string; entityType === "block";', "entity", "block"],
  ["view/a/block-prefix.ts", 'declare const prefix: string; prefix === "block";', "entity", "block"],
  ["view/a/block-kind-string.ts", 'declare const kind: string; kind === "block";', "entity", "block"],
  ["view/a/block-array.ts", 'const values = ["block"]; void values;', "entity", "block"],
  ["view/a/block-includes-string.ts", 'declare const kind: string; ["block"].includes(kind);', "entity", "block"],
  ["view/a/block-local-kind.ts", 'declare const ext: { kind: "block" }; ext.kind === "block";', "entity", "block"],
  [
    "view/a/block-extension-nonmember.ts",
    'import type { UiModule } from "@madarch/contract-ui"; declare const entry: Extract<UiModule, { slot: "object-extension" }>; entry.extension.kind === ("milestone" as string);',
    "entity",
    "milestone",
  ],
  [
    "view/a/block-extension-mixed-branch.ts",
    'import type { UiModule } from "@madarch/contract-ui"; declare const flag: boolean; declare const localKind: string; declare const entry: Extract<UiModule, { slot: "object-extension" }>; const kind = flag ? entry.extension.kind : localKind; kind === "block";',
    "entity",
    "block",
  ],
  [
    "view/a/block-extension-mutable-kind.ts",
    'import type { UiModule } from "@madarch/contract-ui"; declare const localKind: string; declare const entry: Extract<UiModule, { slot: "object-extension" }>; let kind: string = entry.extension.kind; kind = localKind; kind === "block";',
    "entity",
    "block",
  ],
  [
    "interface/web/slot-update-nonmember.ts",
    'import type { UiModule } from "@madarch/contract-ui"; function validKind(e: Record<string, unknown>) { return ["tab", "action", "milestone"].includes(String(e.kind)); } function validDecl(v: unknown) { return validKind(Object(v) as Record<string, unknown>); } export function valid(item: UiModule) { return item.slot === "object-extension" && validDecl(item.extension); }',
    "entity",
    "milestone",
  ],
  [
    "ui/form/src/bad-css.ts",
    'import type { UiFieldLabelProps } from "@madarch/contract-ui"; const FLAGS: ReadonlyArray<readonly [keyof UiFieldLabelProps, string]> = [["stacked", "block"]]; void FLAGS;',
    "entity",
    "block",
  ],
  [
    "ui/form/src/bad-local-keyof.ts",
    'interface LocalProps { readonly block?: boolean } const FLAGS: ReadonlyArray<readonly [keyof LocalProps, string]> = [["block", "block"]]; void FLAGS;',
    "entity",
    "block",
  ],
  ["ui/form/src/css-outside-contract.ts", 'const cls = ["block", "flex"]; void cls;', "entity", "block"],
] as const;

export const enumerationPositives = [
  [
    "interface/web/slot-update.ts",
    'import type { UiModule } from "@madarch/contract-ui";\nfunction validKind(e: Record<string, unknown>) { return ["tab", "action", "block"].includes(String(e.kind)) && Number.isInteger(e.order); }\nfunction validDeclaration(value: unknown) { return validKind(Object(value) as Record<string, unknown>); }\nexport function valid(item: UiModule) { return item.slot === "object-extension" && validDeclaration(item.extension); }',
  ],
  [
    "view/object-page/object-records.tsx",
    'import type { UiModule } from "@madarch/contract-ui"; declare const entries: readonly Extract<UiModule, { slot: "object-extension" }>[]; entries.filter((e) => e.extension.kind === "block");',
  ],
  [
    "ui/form/src/browser.tsx",
    'import type { UiFieldLabelProps } from "@madarch/contract-ui"; const LABEL_FLAGS: ReadonlyArray<readonly [keyof UiFieldLabelProps, string]> = [["stacked", "grid gap-1"], ["block", "block"]]; void LABEL_FLAGS;',
  ],
  [
    "ui/card/src/card-props.ts",
    'import { record, type UiComponentContext } from "@madarch/contract-ui";\nfunction path(raw: Readonly<Record<string, unknown>> | undefined) { return raw?.path; }\nfunction parseItem(raw: unknown) { const row = record(raw); return [row?.description, path(row)]; }\nfunction parseList(raw: unknown, parse: (row: unknown) => unknown) { return Array.isArray(raw) ? raw.map(parse) : []; }\nfunction read(props: Readonly<Record<string, unknown>>, data: Readonly<Record<string, unknown>>) { return [path(props), props.content, parseList(data.items, parseItem)]; }\nexport function card(context: UiComponentContext) { return read(context.props ?? {}, record(context.data) ?? {}); }',
  ],
  [
    "nav/sidebar/slots.ts",
    'declare const descriptors: readonly {prefix: "milestone" | "task"}[]; const items = descriptors.map((descriptor) => descriptor.prefix); declare const selected: string; items.some((k) => k === selected);',
  ],
  [
    "view/a/generic-set-map.ts",
    'const keys = new globalThis.Set(["label", "help"]); keys.has("label"); const labels = new Map([["label", "Details"]]); labels.get("label");',
  ],
  [
    "view/a/metadata.ts",
    "declare const contract: { locale: Record<string, string>; fields: readonly { name: string }[] }; const labels = Object.keys(contract.locale); const label = contract.locale[labels[0]!]; const fields = new Set(contract.fields.map((field) => field.name));",
  ],
] as const;
