# One diagram shell and the ERD as Mermaid

Prototype for change `madarch-47vw.37` (ALX-2962, ALX-2971). The drawing is the
wiki's own diagram section; the sizes are the ones the browser check uses.

## The frame

```
┌──────────────────────────────────────────────────────────────┐
│ [ LikeC4 | Mermaid | archify ]              [ На весь экран ] │  ← one shell
├──────────────────────────────────────────────────────────────┤
│                                                              │
│   loading: «Загружаю изображение…»                           │
│   empty:   «Таблиц пока нет.»                                │
│   failed:  alert + «Повторить»                               │
│                                                              │
│   the engine's picture (ERD: archify page or Mermaid ERD)    │
│                                                              │
├──────────────────────────────────────────────────────────────┤
│ References: the ERD's constraint list (unchanged)             │
└──────────────────────────────────────────────────────────────┘
```

- A neighbourhood picture offers `LikeC4 | Mermaid | archify`.
- A projected ERD offers `archify | Mermaid` and defaults to archify.
- A saved engine a view does not draw falls back to that view's first engine;
  the saved choice stays in `localStorage` and is used by the next view that
  supports it.
- «На весь экран» draws the same picture in a dialog at the dialog's height;
  Escape closes it.
- A refused or failed diagram is a failure with its cause and «Повторить»,
  never an empty picture.

## The Mermaid ERD on a table page

```
erDiagram
  entity_aaa [ "items" ] {
    bigint id PK
    text sku UK "character varying"
  }
  entity_bbb [ "orders" ] {
    uuid id PK
    bigint item_id FK
  }
  entity_bbb }o--|| entity_aaa : "items_order_item_id_fkey"
```

A press on a box opens that table's page (`/e/code.table/<id>` under the
product base); a box the link map does not name stays plain text.

## The embed page's geometry

The embedded archify page measures `.container` and posts the height to the
wiki. Inside its compact viewport query the page now fixes `body` padding and
`.cards` margin independently of `data-nav-stage-rail`, so the chrome's stage
rail probe can neither grow nor shrink the measured height. The full-screen
dialog lets the page take the dialog's height instead of the compact fixed
height.
