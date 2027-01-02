---
'@vercel/board': patch
---

`board inspect` on a Vercel board opens sooner: it asks who you are and which board it is together, and the page's newest events take one request to Vercel's API instead of two.
