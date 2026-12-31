---
'@vercel/board': patch
---

On a local board, `close()` now waits for the background consumer work, state reads, and snapshot writes it has running before it closes SQLite, so closing right after writes no longer logs `ERR_INVALID_STATE` for a finalized statement or closed database. The tables connection now also sets `pragma synchronous = normal`, matching the log connection, so tables commits no longer fsync every time.
