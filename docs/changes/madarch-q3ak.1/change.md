# Keep product MCP discovery within one MiB on the everything draft

Change: madarch-q3ak.1
Base: 215fc90de99d517b8628104aaeb715cdb67851e7
Tasks: madarch-q3ak.1
Kind: no-behavior

## Intent

A worker can initialize `madarch mcp` for a fresh `everything` draft and
receive a complete tool list with usable input schemas.

## Out of scope

Graph operation semantics, authorization, and the catalogue contents are
outside this change.

## Rationale

Every entity-kind alternative included the full attached-edge schema. Edge
endpoints in turn rebuilt the same recursive identity schemas. The tool list
now references shared Zod schemas through `$defs` and carries the named
catalogue value types each write schema can reference. The MCP schema roots
declare object inputs. A value type whose server registers a format of its own
(`git-remote`) is advertised as the equivalent portable pattern, so a standard
client compiles every tool from the reply while the server keeps its format for
the runtime refusal.

## Preserved contracts

- product-wiki/catalog: the starter catalogue keeps the same kinds and relations. The discovery response includes every write alternative generated from those declarations, while runtime validation keeps the server's own value-type formats and refusal codes; only the advertised copy states the portable constraint.

## Coverage

- product-wiki/catalog: static, test

## Where it is seen

Kind: request
Place: `madarch mcp` over stdio

1. Create a fresh draft with `madarch init --template everything`.
2. Start `madarch mcp` for the draft and send `initialize` and `tools/list`.
3. Use the advertised `put_entity` schema to send an evidenced domain. With a
   numeric description the same call returns `SCHEMA_INVALID` at
   `/values/description`.

## Blocking questions

None.

## DONE WHEN

- The complete `tools/list` JSON-RPC line for the `everything` draft fits
  within 1 MiB, including its closing newline.
- A client can compile each advertised schema from the response alone. The
  entity and edge write schemas cover every kind present in the catalogue.
- A valid evidenced write succeeds. A malformed write returns the same
  structured refusal code and field path.
- The compiled binary answers stdio `initialize` and `tools/list` on a
  fresh draft, with the wire size and elapsed time recorded.
