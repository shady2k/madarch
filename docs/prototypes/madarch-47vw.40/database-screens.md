# The database route's four screens

Package C of the database iteration (`madarch-47vw.40`): the catalogue of databases, a database, a table and the new
column page, each stated from a dense header down. The figures below are the layout the templates compose; the
templates themselves are `catalog/templates/pages/catalogue-code-database.yaml`, `code-database.yaml`, `code-table.yaml`
and `code-column.yaml`.

## Databases (the catalogue)

```
Databases                                        [ search… ] [ Найти ]
──────────────────────────────────────────────────────────────────────
Database        Tables   Columns   Indexes   DBMS
madarch              3         5         1   PostgreSQL
other                1         2         0   Not stated
```

- One heading: the page's own title. The records section states no second one.
- Counts are numbers in their own right-aligned columns.
- The DBMS column stands only while some database states one; a row that states none says so.

## A database

```
madarch
Catalogue / Databases / madarch
Repository madarch · Tables 3 · Columns 5 · Indexes 1   (db-schema · db/schema.sql:1)

Database schema
[ the ER picture: items, orders, unused, with the foreign keys between them ]

Tables
Table      Columns   Indexes
items            3         1
orders           2         0
unused           0         0

Migrations
The source does not describe this database's migrations.
```

- The repository and the whole-database counts are the header's metadata line; the schema follows on the first screen.
- The migrations row is the source's own statement, never a raw token and never an empty heading.

## A table

```
items
Catalogue / Databases / madarch / items
[ the statement exactly as the extractor read it, opened from the version it named ]

Columns
Column             Type      Can be empty   Default   Check   References   Indexes
id [PK] [UK]       bigint    ✓                                           items_order
order_id           bigint    ✓                             id           
qty                integer   ✓                                       items_order

Indexes
Name         Columns        Unique      Condition
items_order  order_id, qty  —

Related tables
[ the local ER picture and the foreign keys it carries ]
```

- The columns open the page; a key is a badge beside the column's name; a foreign key is the column it reaches, as a link.
- An index the column belongs to is a link too; an index's own row carries the unique badge.
- The statement closes the page.

## A column

```
id
Catalogue / Databases / madarch / items / id
Type bigint · Table items · References orders.id   (db-schema · db/schema.sql:2)

Properties
Type            bigint
Can be empty    —

References · 1        [ orders.id ]
In indexes · 1        [ items_order ]
Referenced by · 1     [ items.order_id ]

Definition
CREATE TABLE items (id bigint primary key, order_id bigint REFERENCES orders (id), ...);
```

- The type, the table and the referenced column stand in the header's one line, with one provenance chip.
- Properties omit what the source states nothing about.
- The links are chips, and the declaration opens at the line the column's name was read from.

## What the kit does not state yet

The redesign asks for a few cells the UI kit has no mode for: one cell holding a column's type together with its
`NOT NULL`/`DEFAULT`/`CHECK` words, a table row whose direction word differs per row (an outgoing and an incoming
foreign key in one list), a `PARTIAL` badge from a condition's presence, chips inside a table cell, and per-kind counts
in a stats strip. They stand in the change's report rather than being worked around in a template.
