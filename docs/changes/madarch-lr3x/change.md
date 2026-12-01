# A fill of a product without a repository role finishes, and a manifest is read at the cost of its lines

Change: madarch-lr3x
Base: 9174623794506cbe061b7425a3d9c917f55afa54
Tasks: madarch-lr3x
Kind: no-behavior

## Intent
Two red `main` items of CI run 46602714447 on `917462379`, both found by the suite rather than by a change of behaviour.

`test/catalogue-kind-relations.test.ts` ran 31.2 s on that run and tripped the 30-second single-file rule
(`test/slow-files.json`). The cause is the manifest reader, not the test: `readKindsFolderFrom`
(`src/product/manifest/kinds.ts`) walks the lines of every manifest file to keep the location table a finding or a
declaration line is reported at, and it split the whole file text on every turn of that loop — four times per line for a
file of 8 600 lines. Every read of a product's manifest paid it (a manifest is read on the answer to every page, status
poll and Problems read), and this test pays five such reads of the `everything` starter's 503 kind files. The line count is
taken once: with this box's numbers one read of that starter falls from 1 586 ms to 526 ms, and the complete test file
from 23.4 s to 19.6 s.

`test/daemon-one-store.test.ts` failed on clean `917462379` with `semantic-bindings.repository is required by this read`.
Its product declares the `disk` plugin alone; disk still writes one `code.repository` vertex per pin, so the kind stays in
the product's contract, while `useFixturePlugins` drops the `repository` semantic role that would name it. The fill
publishes the product's files, and `finishKnowledgeStore`, which pins the repositories a run filled, asked a product
without that role and refused — the fill was failed by its own finish after every unit had published. Two questions were
being answered by one read: the fill's finish asks whether the product binds the role at all (`bindsRepositoryRole`), and
a product that binds none records no pin and settles `succeeded`; the reader's read asks what the repositories are, and
`listRepositories` answers none only for a product that binds no `repository` role and declares no `code.repository`
kind, refusing a product that declares the kind and lost the binding instead of hiding it (ALX-2319 review). A catalogue
that names its repository kind otherwise than `code.repository` binds the role to that name, and the read follows the
binding. A role the product does declare is read exactly as before.

## Out of scope
- The cost of publishing a product's catalogue, of preparing a store's contract schema and of the manifest reader's
  remaining work per file: the line-table split was the one cost that belonged to no requirement, and the rest is
  measured work of its own (`docs/changes/madarch-64o5.176-final-returns`).
- The slow list's entry for `test/daemon-one-store.test.ts`: the file now measures 12.7 s alone and is green, so
  `madarch-x9a7`'s owner can exit the entry; this change leaves `test/slow-files.json` as it stands rather than move a
  daemon case into the blocking shards under a red-`main` fix.
- Stores written before this change: the read that refused wrote nothing, so no store holds a state it must migrate.

## Rationale
No requirement changes: a run whose units all published is `succeeded` and finishes its store (it failed before), and a
read of a semantic role answers from what the product declares. Both edits are the smallest that keep the requirements;
the manifest reader's hoist carries no behaviour at all.

## Preserved contracts
- fill-orchestrator/completion: a run settles `succeeded` where every planned unit published, and the finish that pins the repositories it filled does not turn that run into a failed one. A product that binds no `repository` role records no pin.
- product-repository/manifest: a product's semantic roles stay the manifest's own declaration; the engine reads a role the product declares and holds no role it does not. A repository read answers none only for a product that binds no `repository` role and declares no `code.repository` kind; a role bound to another kind is read through that kind, and a product that declares the kind and binds no role reports the missing `semantic-bindings.repository`.

## Coverage
- fill-orchestrator/completion: test.daemon-one-store, test.repository-facts-batch
- product-repository/manifest: test.repository-facts-batch, test.kinds-folder-loader

## Where it is seen

Kind: internal
Place: `src/graph/records.ts` and `src/product/manifest/kinds.ts`
Reason: the same pages, answers and fills a person already reaches, at less cost and without the fill's failure; nothing a person sees changes shape.

1. Fill a product that declares the `disk` plugin alone and read the run's end: it is `succeeded`, and it records no
   repository pin; a product whose catalogue declares `code.repository` and drops `semantic-bindings.repository` is
   refused by the repository read with that missing binding, not read as an empty answer, and a catalogue that binds the
   role to a kind of its own name is read through that kind.
2. Read any page of the `everything` starter and compare the manifest read against the previous commit: the same
   answers, about a second less per read for this product's own `madarch/catalog.yaml`.

## Blocking questions
None.
