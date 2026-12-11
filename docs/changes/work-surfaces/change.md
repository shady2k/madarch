# Work tracker surfaces

Change: work-surfaces
Base: 784dca9f046df98b3333327833b316b4b8f20f68
Tasks: madarch-h8j25.7
Kind: behavior

## Intent

Expose work stored in the product graph through the Commander CLI and the
wiki. Both surfaces apply the declared work workflow and share the graph
writer and reservation service.

## Out of scope

Import from other trackers and authenticated product-owner provisioning.

## Preserved contracts

None.

## Coverage

- work-surfaces/commands: test
- work-surfaces/pages: test

## Where it is seen

Kind: command
Place: madarch work

1. Create work with an original request and a prerequisite through the CLI.
2. Open the Work list and filter to ready items.
3. Reserve the prerequisite, post a comment and close it with the CLI.
4. Open the dependent task and inspect its original request and links.
