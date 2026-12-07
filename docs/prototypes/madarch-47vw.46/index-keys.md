# Index keys

An index page places every key in one table, below the access method and condition.

| Column or expression | Position | Type |
| --- | ---: | --- |
| `lower(name)` | 0 | |
| `tenant_id` | 1 | bigint |
| `length(name)` | 2 | |

The named column opens its own page. An expression-only index has the same key table and omits the type column when no key states a type.

| Column or expression | Position |
| --- | ---: |
| `lower(name)` | 0 |
