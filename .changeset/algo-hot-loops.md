---
'@vercel/board': patch
---

On a local board, routing, mention settling, text search folding, and the newest-events read do less work: the router matches routes through a compiled path trie, mentions settle through a handle index, text folds use native case conversion, and `events({ last })` reads only the newest window of the log it needs.
