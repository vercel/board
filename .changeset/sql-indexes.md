---
'@vercel/board': patch
---

Board reads on SQLite and Postgres use composite indexes and index-driven rewrites: thread pages seek by activity order, mention and label filters drive from the terms index (prefixes in the C collation), attachment lookups and `from` filters are index lookups, and `apply` reads its row and root in one statement and its sync rows in one statement.

**Postgres (`postgres()`) without `autoMigrate`: apply this release's `node_modules/@vercel/board/sql/postgres/schema.sql`, then deploy.** It only adds indexes, and building them blocks writes to the tables until it finishes. With `autoMigrate`, and on SQLite, there is nothing to do.
