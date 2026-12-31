---
'@vercel/board': patch
---

On a local board, reading threads after a cursor now continues from the last thread a full page returned, not the log's position. Before, the next read skipped every thread between the page and the end of the log. A restricted reader's cursor also stops at the channels it listed, so a thread in a channel new to it is not skipped.
