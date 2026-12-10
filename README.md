# madarch

Each product's knowledge — its documents, its intended model, its skills,
its prototypes, the wiki that serves them — is a git repository of its own,
apart from the product's code. The `madarch` command creates it, names it,
joins into it the code repositories it spans, and serves its wiki; the same
repository, cloned by a colleague, comes with its code checked out under
`repos/` already.

## Install

The primary install is npm (Node.js 18 or newer):

    npx madarch init

Run it from a code checkout to create a separate product connected to that
checkout, without moving the code. Outside Git it creates an empty draft.
`init [folder]` can also inspect a folder you name instead of the current one.
In a terminal it asks only which template to use. With nonterminal input it
writes a kind and workflow manifest only when it receives a template with a
catalogue, such as `--template everything`. The wiki keeps serving in the
background after init returns.

Use `madarch init <checkout> --template extracted-glossary` to give a new
product a glossary from `**/glossary*.md` in its linked repositories. The
template writes its own `madarch/plugins.lock` using the exact plugin closures
bundled with the executable. A fill of `doc.term` publishes each usage place
through the `docTermUsage` GraphQL relation, with its line range and count.

On macOS, Homebrew is also supported:

    brew install shady2k/tap/madarch

Or install from the release script: `curl -fsSL https://raw.githubusercontent.com/shady2k/madarch/main/scripts/install.sh | sh` (Linux/macOS), or run `scripts/install.ps1` in PowerShell (Windows x64). `madarch init` creates and commits a Git repository, so Git and a configured Git author identity are required. Windows arm64 is not supported.

## Existing

- [Start a product from the repositories you already have](docs/guides/start-a-product.md):
  install madarch, create the product's repository, add your existing
  repositories, push, clone as a second engineer, open the wiki, start the
  work with your agent.
- [Rebuild a stand](docs/guides/rebuild-a-stand.md): what a rebuild of a
  served product is — the binary and the product's starter set together — and
  why a swapped binary alone refuses a plugin's closure.
- `AGENTS.md`: the way this repository itself is worked — the skill set's
  tracker, gates and checks.
- `docs/system/index.md`: the capability specifications, one file per
  capability. `docs/decisions/`: the decisions the system stands on.
