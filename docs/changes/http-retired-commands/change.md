# Retire unused HTTP commands

Change: http-retired-commands
Base: 373d0e51458df48147d8472c24850a520c00d542
Tasks: madarch-64o5.218
Kind: no-behavior

## Intent

Remove unused retired command endpoints and their unreachable implementation, while preserving the selected fill and existing programmatic full fill commands.

## Out of scope

The page rewrite command, MCP registry and wiki page routing.

## Rationale

The removed commands have no browser callers and no longer perform their former lifecycle operations. The selected fill remains unchanged.

## Preserved contracts

- product-wiki/entity-catalogue: authored entity operations and catalogue reads remain intact.

## Coverage

- product-wiki/entity-catalogue: static, test

## Where it is seen

Kind: command
Place: `bun test test/architecture-check.test.ts test/authored-http.test.ts`

1. Run the architecture check against planted orphan addresses, inline 410 stubs and unapproved HTTP servers.
2. Exercise authored entity commands through the HTTP server.
