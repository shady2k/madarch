export const agentGuide = `# Read project knowledge with madarch
Use the workspace graph for requirements, decisions, code links, and deployment facts.
Start with madarch ls to see which node types are present.
Use madarch ls <type> to list nodes of a known type.
Run madarch grep "<query>" to find an entry point.
Narrow grep with --type <type> and --limit <n>.
Run madarch show <id> to inspect a node.
Use --include fields,edges,backlinks,evidence to choose sections.
Use --depth 1 with --direction both to follow relationships in both directions.
Run madarch cat <id> --field <name> to read stored text.
Add --lines 1-20 for an inclusive line range.
Add --json to any of those commands before piping the output.
Check evidence.source, commitSha and verifiedAt before citing a fact.
Treat missing evidence or deployment links as unknown.
Use madarch list and describe for other permitted operations.`;
