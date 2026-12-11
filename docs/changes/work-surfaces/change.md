# Work tracker surfaces

Change: work-surfaces
Base: 784dca9f046df98b3333327833b316b4b8f20f68
Tasks: madarch-h8j25.7
Kind: behavior

## Intent

Expose work stored in the product graph through the Commander CLI and read it
in the wiki. The CLI advances work through the declared workflow and shares the
graph writer and reservation service; the wiki reads one card template and one
list template of the ordinary catalogue and entity pages, and writes nothing.

## Out of scope

Import from other trackers, authenticated product-owner provisioning, and every
wiki write — status, reservation and comment — together with the ready filter,
which the universal collection views carry (ALX-3616).

## Preserved contracts

None.

## Coverage

- work-surfaces/commands: test
- work-surfaces/pages: test

## Where it is seen

Kind: command
Place: madarch work

1. Create work with an original request and a prerequisite through the CLI.
2. Open the kind's page in the catalogue: its tasks with their status and priority.
3. Reserve the prerequisite, post a comment and close it with the CLI.
4. Open the dependent task and inspect its original request, fields, links and comments.
