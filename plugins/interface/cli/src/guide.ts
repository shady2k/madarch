export const agentGuide = `# Read project knowledge with madarch
Use madarch types or madarch types --query FR to find an enabled type (madarch_types in MCP).
Describe an exact type with madarch types <type> --json to get its schema and prerequisites.
Run madarch search "<query>" to find an entry point (madarch_search in MCP).
Narrow search with --type <type>, --limit <n>, or --path <prefix>.
Run madarch show <id> to inspect a node (madarch_show in MCP).
Use --include fields,edges,backlinks,evidence to choose sections.
Run madarch neighbors <id> to follow direct relationships (madarch_neighbors in MCP).
Use --direction in|out|both, --relation-types <types>, --node-types <types>, and --evidence for edge provenance.
Use --json and pass the returned cursor to --cursor with the same filters for the next page.
Run madarch text <id> --field <name> to read stored text (madarch_text in MCP).
Add --lines 1-20 for an inclusive line range.
Run madarch impact <id> --to <id> to find the shortest path (madarch_impact in MCP).
Check evidence.source, commitSha and verifiedAt before citing a fact.
Treat missing evidence or deployment links as unknown.

# Write project knowledge with madarch
Use madarch write or madarch_write to submit ordered changes in one atomic batch.
Pass an idempotency key with --key and a JSON array of {type, action, input} entries with --writes.
Use --dry-run (dryRun in MCP) to validate the batch before committing it.
Run madarch write --help for the command syntax and a copy/paste example.`;
