# Stabilize embedded ER diagrams on resize and reconnect

Change: madarch-47vw.35
Base: 46c7d3a9c7fc7a9841735da095d00cc8fe85b996
Tasks: madarch-47vw.35
Kind: no-behavior

## Intent

Keep published ER diagrams visible and interactive when readers open a direct link, reload, change languages, or recover their connection.

## Out of scope

Demo deployment and graph filling.

## Rationale

The embedded diagram surface uses a width-based height. Archify's standalone viewport-based minimum fed the frame's measured height back into the next minimum. The embedded surface now owns that minimum, and the app caps the frame at 900 px while keeping taller content scrollable.

When the browser cancels the iframe navigation before committing its response, the iframe can stay on its initial blank document. A successful connection probe or a reconnect of the event stream replaces the pending frame once. The event stream still controls which page reads need revalidation, and completed views retain their camera and links.

The browser fixture uses a fixed graph product identity. This keeps the grid order of two tables with the same display name reproducible while exercising the full set of foreign-key records.

## Preserved contracts

- product-wiki/views: the published templates still declare each ER view. Archify renders every entity and relation the projection supplies, and the table page exposes its foreign-key details and links.

## Coverage

- product-wiki/views: test

## Where it is seen

Kind: request
Place: direct database and table page requests and their embedded Archify document in the product wiki

1. Open a database or table page directly, reload it, and switch between English and Russian.
2. Wait three seconds after the table diagram appears. Use its camera and open a related entity.
3. Cancel a diagram navigation as Chromium receives its response. After the connection recovers, check that the view and foreign-key details appear.

## Blocking questions

None.
