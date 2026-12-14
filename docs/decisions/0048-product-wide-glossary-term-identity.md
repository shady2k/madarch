# 0048 Product-wide glossary term identity

Accepted 2026-12-14. [Owner decision ALX-3973](mention://issue/01a27030-26f9-76bc-8880-d56f2c9fb634) and [migration ALX-3968](mention://issue/01a2702b-7318-7ec1-8089-9020b57347ca).

A glossary term names a concept in one product. Its stable key is the product-scoped
`identifier`. Preferred labels, synonyms and definitions can change, and distinct
concepts can share a label. A term fill can use the product and source material as
evidence without a business-domain prerequisite. The product root only orders the
plan, as specified in [0043](0043-ordering-and-required-fill-parents.md). A person
can author a term as soon as the catalogue is published. Documents refer to terms through `uses`. The training reference may additionally
record a domain association.

The transition takes an explicit, reviewed table of old and new identities.
The writer creates a separate immutable identity for each new key and journals
its membership through `system.merge`. Exact key and UID reads resolve membership
through `graph_merge_target`. The existing vertex retains its key, UID, original
assertions and edge endpoints under [0039](0039-core-graph-model.md), item 28.
Item 32 accepts a single full current key on an active member of the same kind
and scope for a canonical vertex whose own key predates the current contract.
The member must carry the usual matching immutable key assertions.

Publish the catalog and bindings together, or keep the product offline through
both steps and verify before opening it. Before reopening writes, rollback
restores the prior contract and undoes the journal bindings. After reopening
writes, use item 32's allocation rules for later assertions before undoing
membership.

The repository maintenance runner takes the private PostgreSQL socket, the
prospective product folder and the verified transition TSV. Run it against
the closed copy. It installs the prospective assertion contract without
resetting the store and commits the bindings with catalogue publication.

```sh
bun scripts/apply-key-transition.ts <private-socket-directory> <offline-product-folder> <verified-tsv>
```

The archived Markdown extractor advertises `name` as its key. A prospective
catalogue for an extracted product needs a producer that supplies the new
`identifier` values. Retain existing usage edge declarations when their
history remains part of the product.
