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

## What is not a rebuild

Replacing the binary over an untouched product is not a rebuild. The product keeps the plugin sources and the
`madarch/plugins.lock` it was seeded with, and that set of files no longer hashes to the closure the new release carries.
The plugin then may not write: the run refuses it as `needs-approval` and names the closure's 64-character hash, which is
the engine's evidence and not a defect of the product. A stand rebuilt whole never meets that refusal; a stand whose
binary was swapped over an older product meets it on its first fill.

The kind templates matter for the same reason from the reading side: they are the pages a person sees, and a stand whose
pages come from an older `main` shows a product that the built `main` no longer describes.

## The check after a rebuild

1. On the stand, press a fill that runs the deterministic plugins (no agent) over one kind.
2. The run's page shows the plugin's rows published — no refusal, no approval sentence.
3. `/p/logs` shows the closure hashed for this build, and no `needs-approval` entry stands beside it.
4. In the product's repository, `git status --short` reports nothing after the sync: the plugin sources, the lock and the
   templates are the ones the rebuilt `main` carries.
