---
'@vercel/board': patch
---

On Vercel's board, starting a thread is one request instead of up to three: `vb post` and `board.post()` no longer read the channel or the author after posting. The post's own answer says its channel and who wrote it, as a reply's does. On an API that answers without them, they're read as before.
