# Rebuild a stand

A stand is a product a person walks in a browser: `madarch init` seeded it from a starter template, `madarch start` serves
it, and every fill it runs executes the plugins that product carries. The engine and the product it serves are two builds,
and a stand is only honest while both come from the same `main`.

## What counts as a rebuild

Rebuilding a stand means two things done together, from one `main`:

1. **The engine.** The `madarch` binary is built from that `main` and started again on the product.
2. **The product's starter set**, as that `main` compiles it in:
   - the plugin sources under `plugins/*`;
   - the lock `madarch/plugins.lock`, which names each plugin's closure;
   - the demo product's kind templates under `catalog/templates/`, including the page templates in
     `catalog/templates/pages/*.yaml`.

Either the product is made again from its template by the new build (`madarch init <folder> --template <id>`, with the
product's own repository left in place), or those three places are brought to `main` inside the running product. Both are
a rebuild; the choice only decides whether the product's other files are reseeded as well.

## Update catalogue declarations in place

Stop the product's server and Fill with `madarch stop` using the same products home. With the new binary, run
`madarch catalogue update --product <folder>`. A bundled plugin is eligible when its entire source tree and
the matching lock entry are identical to a known previous bundle. The command writes eligible plugins and
their lock entries in one Git commit. Commit any pending changes to those paths first. The command reports
skipped plugins individually. Keep local plugin edits separately and restore matching sources and lock
entries from the new release when a plugin needs manual migration.

The command also adds missing starter rules and registry entries. It replaces a kind file only when its bytes
match a known older starter declaration. For example, the use-case step declaration from before
person authorship can be updated in place.

For a product with legacy concept IDs and no prefix registry, use
`madarch catalogue update --kinds-only --product <folder>`. This applies the registered kind upgrades while
skipping plugin upgrades and keeping the metadata file intact until the product's concept IDs can be migrated
together with the registry.

Each skipped declaration is reported with its path. A skip means the local declaration needs review before
any change. Missing kinds stay absent. Review the resulting changes in the product's working tree with
`git diff -- madarch`. You can keep them in the product repository with your normal commit workflow.

Restart the product with the new binary. On startup the existing manifest publication validates the
catalogue and publishes it, including the new lock. If validation fails, the server log names the findings and
readers continue to use the previous publication. Retry Fill after the updated catalogue is published.
For rollback, stop the product and restore the previous binary together with its matching plugin sources and
lock. If an interrupted upgrade leaves a `.madarch-plugin-upgrade-*` folder, inspect its `original-files` directory
before trying again. Page templates still follow the rebuild procedure above.

## What is not a rebuild

Replacing the binary over an untouched product is not a rebuild. The product keeps the plugin sources and the
`madarch/plugins.lock` it was seeded with, and that set of files no longer hashes to the closure the new release carries.
Fill reports the affected plugin and its closure or interpreter mismatch. A matching historical bundle can use
`madarch catalogue update`. The failure details explain how to recover a locally edited or unknown bundle.

The kind templates matter for the same reason from the reading side: they are the pages a person sees, and a stand whose
pages come from an older `main` shows a product that the built `main` no longer describes.

## The check after a rebuild

1. On the stand, press a fill that runs the deterministic plugins (no agent) over one kind.
2. The run's page shows the plugin's rows published — no refusal, no approval sentence.
3. `/p/logs` shows the closure hashed for this build, and no `needs-approval` entry stands beside it.
4. In the product's repository, `git status --short` reports nothing after the sync: the plugin sources, the lock and the
   templates are the ones the rebuilt `main` carries.
