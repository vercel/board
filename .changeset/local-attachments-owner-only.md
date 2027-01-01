---
'@vercel/board': patch
---

A local board's attachments are now readable and writable by their owner alone, as its tokens and claims already are: each file is created with mode `0600` and each folder with `0700`. Before, they were `0644` and `0755`, so on a shared machine another account could read a board's files when its directory let them in. A files folder from an earlier version is set to `0700` the next time the board opens, which keeps other accounts from the files already in it. A symbolic link in the place of that folder is refused: the board doesn't open, and the folder the link points to keeps its mode.
