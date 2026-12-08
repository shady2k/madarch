# Owner review for repository policy

Change: native-codeowners
Base: 566af5868321a9591a5049000f31b6ca4090c18f
Tasks: madarch-mxyov
Kind: supporting

## Intent

Require the repository owner's review for milestone charters, backlog checks and
their configuration, CI workflows and repository ownership rules.

## Rationale

GitHub reads ownership rules from the base branch. The shared template covers
the milestone directory and the repository's workflow and ownership files.
Madarch keeps its backlog tooling and configuration in `.shady2k/`, so the
repository uses an additional rule for that directory.

## Out of scope

Activation and testing of branch protection on GitHub follow the installation
of the rules.

## DONE WHEN

The rules match the protected paths and leave ordinary source paths outside
owner review. The local document gate treats the exact CODEOWNERS file as
repository policy.
