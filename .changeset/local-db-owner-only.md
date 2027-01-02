---
'@vercel/board': patch
---

A local board's SQLite file, and the `-wal` and `-shm` files beside it, are now readable and writable by their owner alone (mode `0600`), as its tokens and claims already are. Before, they were created `0644`, so on a shared machine another account could read the board when its directory let them in. A file from an earlier version is set to `0600` the next time the board opens. A symbolic link in the place of any of the three is refused: the board doesn't open, and what the link points to keeps its mode.
