# A database page keeps its picture while it redraws, and a retained citation names the file it shows

Change: madarch-syeyz
Base: fc77f7195659f0ab1f15b9636ed847334b32292f
Tasks: madarch-syeyz
Kind: no-behavior

## Intent

ALX-3119, the CHANGES of the review of PR #521. The card the stage was written from (ALX-3114) asks for a diagram frame
that never collapses while it redraws, and for a retained citation whose tab names the file it shows. The first
implementation kept the last picture only when the renderer answered nothing at all, and named the file only inside the
page, so neither requirement stood in front of a reader: a tall ERD still fell to the frame's reserve on every engine
change and every press on the isolated-table filter, and the tab of a citation still read «Открыть исходный код». Three
corrections, and nothing else changes.

- **The frame keeps the picture it holds, whatever the renderer hands back.** A projected ERD's archify answer is an
  `ArchifyPane` whose frame stands out of the flow (`data-hidden`) until its document reports ready, so the shell took a
  node it could not see for the picture and dropped the one it had; the height the last picture gave the frame went with
  it. The next picture now mounts beside the held one, which is how the hidden frame finishes loading, and only a picture
  that is really drawn replaces the held one. The empty and failed states still stand in the frame, in reserve height.
- **A template that draws no header names its page through the section that holds it.** A section may state
  `titleVariable`, the page variable carrying the name it shows (`source-evidence.yaml`: `titleVariable: path`), and the
  page-title mechanism (`pageTitleOf`) reads that variable from the address when the composition holds no `header`. The
  wiki tab and `document.title` of a retained citation therefore read `graph-definition.graphql`, not the address's task.
- **A diagram's read is cancelled with the page or the engine that asked for it.** The projected ERD's Mermaid read and
  the neighbourhood picture's renderer read are held by their effect and aborted when it is cleaned up, so a reader who
  leaves a picture keeps no request open and no answer is applied to a surface that is gone. This is what the red `checks`
  job of PR #521 reported as an unhandled `AbortError` between two wiki test files.

## Rationale

Kind `no-behavior`: the requirements of the stage stand as they were written, and this change is those requirements
finally holding. The frame's reserve at `clamp(240px, 30vw, 420px)`, the renderer control, the states a picture passes
through, the addresses a citation stands at, the pinned read's own query and the diagram's renderers are untouched. Only
what the reader sees during an update, and which name the tab carries, changed — which is what ALX-3114 asked for.

## Out of scope

The stand walk on `vm-agents` and the browser acceptance of the four ALX-3113 findings (the stage's coordinator), the
pagination and column-diagram findings of the same review (delivered by ALX-3114), and any renderer work: archify,
Mermaid and LikeC4 stay the only renderers.

## Preserved contracts

- wiki/diagrams: a page's picture is drawn by one of the three renderers, the shell keeps the reader's choice and falls back to the view's default, and the whole picture opens in the window on a press.
- wiki/pages: each part of the model keeps its page, and a retained citation still opens at its first cited line with «Открыть полный файл» beside the path.
- product-wiki/shell: the frame is the positioning context of its own corner control, and the empty and failed states stay readable inside it.

## Coverage

- wiki/diagrams: test
- wiki/pages: test
- product-wiki/shell: test

## Where it is seen

Kind: screen
Place: a served product's wiki, on a database page's diagram and on a retained citation
Mockup: docs/prototypes/readable-database-page.html
Reason: the numbers are in the stage's report — a 720 px picture kept its 720 px frame through an update where it used to fall to the 420 px reserve at a 1440 px window, and a citation's tab reads its file's name.
1. A reader opens a database page whose ERD stands taller than the frame's reserve and switches the renderer from Mermaid to archify: the picture stays, dimmed, with one loader inside the frame, and the page does not jump.
2. The reader presses the isolated-table filter: the frame keeps its height until the answered picture arrives.
3. The reader opens a retained citation of `src/adapters/schemas/graph-definition.graphql`: the wiki tab and the browser's title read `graph-definition.graphql`, and the path and «Открыть полный файл» lead to the whole file.

## Blocking questions

None.

## DONE WHEN

- A frame being redrawn holds the picture it had, hidden next frame and all, and the ERD's tests fail if the held picture
  is dropped.
- A retained citation's wiki tab and `document.title` read the file's own name, and the test reads the tab, not the page's
  own title.
- `cd wiki/app && bun test` exits 0 with no unhandled error between test files, and a page that leaves a diagram cancels
  the read it started.
