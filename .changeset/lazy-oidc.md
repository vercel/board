---
'@vercel/board': patch
---

The CLI loads `@vercel/oidc` only when it needs a deployment's OIDC token or your `vercel login`. With `BOARD_TOKEN` or a passed token, each command starts about 70ms sooner.
