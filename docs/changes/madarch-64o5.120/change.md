# Read text mentions through GraphQL and built-in agent files through MCP

Change: madarch-64o5.120
Base: c679fae4d203611688fd7e6a495ad22278659d2b
Tasks: madarch-64o5.112, madarch-64o5.120
Kind: no-behavior

## Intent

Entity links in authored text appear in the source's outgoing links, the
target's backlinks and the typed mention connections. Writing a catalogue
entity's declared title as plain text returns a candidate and its span.

The built-in agent reads graph facts and source bytes through the unit's MCP
server. Pinned source reads keep their matching blob assertion in the unit
journal. An agent plugin that uses ACP for graph file reads declares
`agent.acpReadFiles: true` and limits reads with its existing `agent.roots`.

## Rationale

Stored mention occurrences belong to their assertions. The read projects
active vertex assertions to their subject entities and preserves the
occurrence discriminator for repeated links. Title declarations supply names
to the existing mention dictionary when the product publishes its catalogue.

## Out of scope

Changes to how the writer validates UID tokens or stores assertion history.

## Preserved contracts

- product-wiki/acp-agent: a fill unit still receives its prompt and MCP server in its own ACP session.

## Coverage

- product-wiki/acp-agent: test

## Where it is seen

Kind: request
Place: MCP `put_entity`, the GraphQL entity connections and the built-in fill agent's ACP session

1. Write a decision with UID mentions in its context. Query its outgoing and
   typed mention connections, then read the targets' backlinks.
2. Replace the UID occurrences with the decisions' plain titles and check the
   write's candidates and spans. Read the connections again.
3. Fill a kind with a scripted ACP peer. Inspect the file capability during
   initialization, request the same graph file through ACP and MCP, and check
   that MCP returns the source text.
