# Reuse the engine installation when the database clock moves backward

Change: madarch-64o5.199
Base: f84b0a29f7f954109e3e64005825f588b4f9b648
Tasks: madarch-64o5.199
Kind: no-behavior

## Intent

Keep one installation per engine producer and product when PostgreSQL's wall
clock moves backward across repeated or concurrent starts.

## Out of scope

- The historical incident diagnosis and the database schema.

## Rationale

An installation write can already be visible in a PostgreSQL transaction while
a wall-clock lookup still falls before its recorded or valid start time.
Startup reads committed and transaction-local installation claims under the
graph write lock. It orders the claims by recorded sequence and respects
context boundaries, validity ends, and source retractions. Multiple active
matches for one installation key cause an error that lists their UIDs.

A new startup operation and its author link begin together at the later of
the normal operation start and the author's active existence start. The
writer checks the author at that time and PostgreSQL checks the validity
boundaries on commit.

## Preserved contracts

- graph-queries/as-of: public graph queries and catalogue publication continue to respect the requested valid and recorded times.

## Coverage

- graph-queries/as-of: test

## Where it is seen

Kind: internal
Place: system installation and engine startup
Reason: Repeated starts keep the installed producer identity and record a new operation for each owned startup.

1. Repeated starts of system-installation and disk reuse their UIDs after an injected clock correction in the same transaction and on a second PostgreSQL connection.
2. On a fresh store, a competing transaction waits for the installation write and sees the result of its commit or rollback.
3. Expired and retracted claims are excluded from discovery. A live duplicate is reported even when an installation is cached.
4. Explicitly dated facts retain their visibility and startup lineage passes PostgreSQL's constraints on commit.
