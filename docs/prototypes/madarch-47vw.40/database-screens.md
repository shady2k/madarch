# Database documentation screens

## Databases

```
Databases

Databases 2     Tables 4     Columns 6     Indexes 1

[ Search ]  Tables  Columns  Indexes  Outgoing links  DBMS
madarch          3        5        1               1  PostgreSQL
other            1        1        0               1  Not stated
```

## Database

```
Catalogue / Databases / madarch
madarch
Repository madarch   Tables 3   Columns 5   Indexes 1   db/schema.sql:1 · db-schema

Database schema                             [archify | Mermaid]
[ ER diagram with linked tables ]

Tables
Table      Columns   Outgoing links   Indexes
items            3                6         1
orders           2                4         0
unused           0                1         0

Migrations
The source does not describe this database's migrations.
```

## Table

```
items
db/schema.sql:2 · db-schema

Columns
Column          Type and constraints    References    Indexes
id [PK] [UK]    bigint · NOT NULL
order_id [FK]   bigint · NOT NULL       id            [items_order]
qty             integer                               [items_order]

Indexes
Name          Columns           Flags       Condition
items_order   [order_id] [qty]  [PARTIAL]   qty > 0

Related tables
[ Local ER diagram ]

Foreign keys
Direction       From             To         Source
Outgoing ↗      items.order_id   orders.id  [db/migration.sql:1]

Definition
[ Open source ]
```

## Column

```
order_id
Type bigint   NOT NULL   Table items   FK → id   db/schema.sql:2 · db-schema

Properties
Type          bigint
Can be empty  No

References (FK)   [id]
In indexes        [items_order]

Definition (DDL)
[ Open source ]
```
