# Diagrams keep their colours, and «Во весь экран» shows the whole picture

Change: madarch-47vw.15
Base: e881c09cfa60dc281bff23d7bf28e8b2daf58693
Tasks: madarch-47vw.15
Kind: no-behavior

## Intent
A diagram's nodes shall keep the colours that tell their kinds, layers and component types apart in both colour schemes,
and the «Во весь экран» modal shall show the whole picture at the modal's own height, with no cropped bottom and no empty
band under it.

## Out of scope
- The server's Mermaid source and the archify renderer's own document: the client paints their palettes, their bytes stay.
- A per-node colour for a Mermaid picture: the server's Mermaid source carries node ids and labels only, so a kind
  cannot be recovered on that side without changing the renderer's output.
- The standing 72vh picture cap outside the modal, zoom behaviour, navigation, and any page other than the diagram
  section.

## Rationale
`readDiagramTheme()` handed every renderer one neutral fill (`--surface-active`) for all of its colour slots, and the
wiki's own sheets forced that one grey onto every LikeC4 element and onto every archify component type. The kit's
categorical tokens (`--chart-cat-1` … `--chart-cat-7`) are the only hues it has, and they are already stepped for light
and dark and checked for a colour-vision deficiency; the palette now derives every node fill from one of them as a tint
over the page (18% of the hue in light, 30% in dark) and every node border as a stronger tint (55% / 60%), so a label
keeps AA contrast in both schemes. The LikeC4 pane reads each element's kind from the server's laid-out view
(`views.index.nodes[].kind`) and writes one rule per node into the runtime's shadow root; archify keeps its own
component-type variables (`--frontend-fill`, `--backend-fill` and their strokes), painted into the same-origin frame after the frame
answers its `themed` message. Mermaid's three node slots take three different categorical hues instead of one.

The modal called `DialogBody` without `fill`, so the body never took the modal's filling height; the picture stood on its
standing frame (540px, archify's iframe) inside a 92dvh surface, which left the bottom of a tall picture inside a
scrollport's cap and the remaining height empty. The body now takes `fill`, and the fullscreen sheet makes it the one
grid row the picture stretches into, with the Mermaid zoom bar kept at its own height and its frame, LikeC4's view and
archify's frame taking the rest (`max-height: none` inside the modal, so the picture's fit measures the modal's height).

## Preserved contracts
- product-wiki/architecture: the section's diagrams still follow the reader's scheme and the palette still holds AA contrast in both (diagram-contrast.test.ts).
- product-wiki/app: the section keeps its renderer choice, its failure message, its node navigation and its zoom controls (diagram.test.tsx, mermaid-pane.test.tsx).

## Coverage
- product-wiki/architecture: test, static
- product-wiki/app: test

## Where it is seen
Kind: screen
Place: a product entity page's diagram section, and its «Во весь экран» modal
Mockup: docs/prototypes/madarch-64o5.129/fullscreen-1440-light.png

1. Open an entity page that has a diagram. The nodes are not one grey: LikeC4 nodes of different kinds carry different
   hues, archify's root and its neighbours read apart, and Mermaid's nodes take a coloured fill; in the dark scheme the
   page darkens but the hues stay.
2. Press «Во весь экран». The diagram fills the modal from under its title to its bottom edge, whole, with no cropped
   third and no empty band beneath it; Escape closes it.
