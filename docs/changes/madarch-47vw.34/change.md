# Scope plugin file reads before loading graph facts

Change: madarch-47vw.34
Base: b137e0b2a428b3bea6a832be5554cdd906c25116
Tasks: madarch-47vw.34
Kind: no-behavior

## Intent

Keep schema fills within the ordinary plugin deadline by following file memberships and key edges only for paths the plugin requested.

## Rationale

The acceptance trace spent 14 seconds on two full graph file listings during a single index turn. The second listing matched no files. The plugin still had to read the selected sources, compare its current output and publish its evidence. Those steps together reached the unit deadline during the last write.

The file listing now matches paths before loading assertions when the path is part of the key. A path held in a value is matched after the file values are read. Both paths restrict the membership and identity edge reads to selected files.

## Preserved contracts

- fill-orchestrator/completion: all schema facts and their pinned evidence still reach the existing writer. The plugin deadline and publication rules stay in effect.

## Coverage

- fill-orchestrator/completion: test

## Where it is seen

Kind: request
Place: the ordinary plugins-only fill and its run history

1. Fill the database catalogue of a repository with TypeScript schema and unrelated files.
2. Read the completed run, open an index and follow its source evidence.
