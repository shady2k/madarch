# Reduce glossary usage partition overhead

Change: madarch-1vne
Base: 3d33177462d2ec9a3c268d9522121818482a7087
Tasks: madarch-1vne
Kind: no-behavior

## Intent
Increase the file-byte budget per glossary usage partition and refine dense partitions before writing. Preserve extracted facts and evidence.

## Rationale
A larger file-byte budget reduces repeated partition work. Before writing, the glossary measures the serialized reconciliation requests, including retirements and preconditions. Oversized partitions split by file and, when one file is still too dense, by ordered edge ranges. Each range reads and reconciles only its share of the file's edge opinions.

Preview stops once the collected mentions reach its byte budget. Line ranges restrict the source scan and the graph read before assertions, evidence, and revisions are loaded. Same-line boundaries compare complete edge identities in Unicode code point order. Joined partitions count each published subject once across their sealed descendants.

The shared Git reader reuses decoded blobs and their line offsets across child range reads. A least-recently-used cache retains up to eight blobs and eight MiB of decoded text and line indexes.

## Out of scope
Changes to the plugin SDK, extracted facts and evidence.

## Changes to requirements
None.

## Preserved contracts
- fill-orchestrator/publish: publication remains per unit generation.

## Coverage
- fill-orchestrator/publish: test

## Where it is seen

Kind: internal
Place: glossary usage partition planning
Reason: the facts and evidence presented to readers do not change.

1. Run deterministic glossary filling; it processes larger file partitions.
