---
'@vercel/board': patch
---

A board URL that points at an inspector's page, like `vb inspect`'s, which answers every path including `/api/board`, now fails with `wrong_url` and suggests dropping `--url`, instead of saying it's behind Vercel Deployment Protection.
