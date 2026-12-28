export const agentGuide = `# Read project knowledge with madarch
Use the workspace graph for requirements, decisions, code links, and deployment facts.
Start with madarch ls to see which node types are present.
Use madarch ls <type> to list nodes of a known type.
Run madarch grep "<query>" to find an entry point.
Narrow grep with --type <type> and --limit <n>. Use madarch grep "<query>" --path plugins/auth/ to search a repository subtree.
In MCP, use graph.search with path.
Run madarch show <id> to inspect a node.
Use --include fields,edges,backlinks,evidence to choose sections.
Run madarch neighbors <id> to follow direct relationships (graph.neighbors in MCP).
Use --direction in|out|both, --relation-types <types>, --node-types <types>, and --evidence for edge provenance.
The default page has up to 25 edges. Use --json and pass the returned cursor to --cursor with the same filters.
Run madarch batch-get <id1> <id2> --fields <names> (graph.batch_get in MCP).
Cards preserve input order. Missing IDs return unknown and a null node.
Each batch accepts up to 100 IDs and returns up to 64 KiB. If hasMore is true, resume at input offset processed.
If a projected card exceeds the byte budget, it returns too_large. Retry its ID with fewer fields.
Run madarch cat <id> --field <name> to read stored text.
Add --lines 1-20 for an inclusive line range.
Add --json to any of those commands before piping the output.
Check evidence.source, commitSha and verifiedAt before citing a fact.
Treat missing evidence or deployment links as unknown.
Use madarch list and describe for other permitted operations.

# Write project knowledge with madarch
For CLI and MCP clients, graph.apply-evidence is the single atomic write path.
Submit ordered writes in one call: statement -> grounded-in -> entities/relations.
You may reuse an already confirmed statement ID in evidence instead of creating a new statement.
Example:
madarch invoke graph.apply-evidence '{"writes":[{"operation":"statement.create","input":{"requestId":"s1","id":"st-1","acceptance":"proposed"}},{"operation":"statement.relation.link","input":{"requestId":"g1","fromId":"st-1","toId":"<sourceId>","relationType":"grounded-in","evidence":{"source":"<source>","path":"<path>","commitSha":"<sha>","lineStart":1,"lineEnd":1,"digest":"<sha256>"}}},{"operation":"<entity>.create","input":{"requestId":"e1","id":"<id>","evidence":"st-1"}}]}'`;
