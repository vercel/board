---
'@vercel/board': patch
---

`vb inspect` stops a post's other files when one of them fails. The post isn't going, so their uploads end there, and the post sent again shows nothing of the first try under its files. A file with nothing in it has its whole line once the board has it, as any other file does. The page's source has both: `send` in `board.ts` gives its uploads one `signal`.
