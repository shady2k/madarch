# A template is judged by Ajv, and every refusal keeps the line of its YAML node

Change: madarch-page-contract-ajv-e82mo
Base: 94c104c219cc5f6c32ce085630588ebdfdcf208e
Tasks: madarch-page-contract-ajv-e82mo
Kind: no-behavior

## Intent

The page contract's validator (`src/page-contract/validate.ts`, decision 0036 section 9) judged a YAML document
against the JSON Schema of `src/page-contract/schema.ts` with a walk of its own. The walk knew `type`, `required`,
`properties`, `additionalProperties`, `items`, `enum`, `pattern`, `minItems`, `minProperties` and `oneOf`, and nothing
else — so a template that broke `minimum` or `maximum`, which `diagram.params.pageSize` has stated for as long as the
component has, passed validation here and was refused later, at the reader. The walk also returned at the first `oneOf`
shape that fitted, so a parameter no component schema declares passed beside a structure that fitted.

The judgement is Ajv's now, against the draft 2020-12 dialect `schema.ts` declares, compiled once per schema for the
life of the process. What the hand-written walk was there for stays: a `yaml` node keeps the range it was read from and
a value has none, so each refusal's `instancePath` is walked back into the document to the node that stands there, and
the finding names the file, the node's 1-based line, the dot path a reader follows and the words the findings have
always used. The public contract (`TemplateFinding`, `readTemplate`, `resolveTemplate`, the template findings the
server publishes and the Problems page shows) is unchanged.

## Out of scope

- What the schemas say. No keyword is added or removed from `schema.ts`; `minimum` and `maximum` were already stated
  there and are enforced now.
- The section-level refusals `template.ts` makes on its own (a section that states no `component`, a section that
  states no `params` for a component that needs one, a `source-link` cell without its repository kind): they are not
  schema judgements and are untouched.
- The catalogue's own templates. `check:catalog` validates them and reports no finding before and after.

## Rationale

Every keyword enforced here was stated by the schema before this change, so no capability requirement moves: a
template that the contract always refused is refused at validation instead of at the reader.

## Changes to requirements

None. Every keyword enforced here was stated by the schema before this change; a template that the contract always
refused is refused at validation instead of at the reader.

## Preserved contracts

- product-wiki/pages: test — which pages a product has, and their addresses, do not move: the templates this validator judges are the same files with the same sections, and only a template that breaks a keyword its schema already states is refused at validation instead of at the reader.

## Coverage

- product-wiki/pages: test

## Where it is seen

Kind: internal
Place: the template findings the server publishes and the Problems page shows (`templateFindings`)
Reason: a template the catalogue ships is unchanged; only a template that breaks a keyword its schema already states is refused, and the reader sees that refusal where the findings are already listed rather than a page failing later

1. A product author writes a `diagram` section with `pageSize: 500`, and `bun run check` — or the wiki's own read of the product — refuses the template naming the file under `templates/`, the line of `pageSize` and its path.

## Blocking questions

None.

## Design and decisions

- **Ajv, and only the translation beside it.** `Ajv2020` with `allErrors`, `strict` on and `strictRequired` off (a
  component's `oneOf` shapes name the property they read by `required` alone, the property itself declared once beside
  them), and `ajv-formats` installed the way `src/graph/value-types.ts` installs it. One `WeakMap` from schema object to
  `ValidateFunction` compiles a schema once; `parametersSchema(component)` hands out one object per component so that
  map is hit rather than a fresh object compiled per template file.
- **A finding is one refusal of one node.** Ajv reports every failing keyword of a document in one pass; the findings
  keep the shape a reader has always met — one refusal per node, by the first keyword the node breaks, and one per
  missing property or per key the schema does not take, since a map may lack several.
- **A `oneOf` is read as it was.** A value that fits none of the shapes is refused by the first shape's own refusals,
  one line per part of it the value lacks. What the shapes say is the choice's business alone: a `required` or an
  `additionalProperties` the schema states beside them belongs to the node, so a relation that names no connection and
  an undeclared key is refused for both, the key on its own line. A value that fits several shapes has no shape's
  refusal to stand on and is refused as fitting several, naming the shapes it matched (`passingSchemas`).
- **The architecture guard follows the cache.** `pageFormatTupleLiteral` (in `scripts/check/architecture/`) proves that
  the `FORMATS` tuple is vocabulary only when the component dictionary that carries it reaches template validation. It
  required the `properties: held.parameters` expression inside the `parametersSchema` return statement; the cache holds
  that dictionary in a constant, so the guard now follows the constant to the return that names it — and still refuses a
  dictionary no return reaches, which its own test states both ways.
- **The new test file is measured.** `.github/workflows/single-file-timings.json` carries its single-file run
  (4 474 ms), which `check:slow-tests` requires of every changed test file.

## Acceptance evidence

- `bun run check` exit 0 in box `alx3157-ajv` (4 vCPU / 8 GiB): tsc, `check:architecture` (394 violations, all listed),
  `check:ui`, `check:catalog`, `check:workflows`, `check:slow-tests`, `check:quarantine`, `check:tests`.
- `test/page-contract-validation.test.ts`, `test/page-contract.test.ts`, `test/page-contract-command.test.ts` and
  `test/protocol-literals.test.ts` together: 95 pass, 0 fail.
- The template and page-contract files that read the validator (eleven more): 93 tests, 0 fail.
- CI on the pull request carries the sharded suite; the box's full blocking run is the sharded CI's job per the
  project's rule of 07.12.2026.

## DONE WHEN

A template that breaks any keyword its schema states — `minimum` and `maximum` included — is refused before it is
served, with a finding naming its file, the 1-based line of the YAML node and the dot path a reader follows, and the
findings of every template the catalogue ships are the ones they were before the judgement moved.
