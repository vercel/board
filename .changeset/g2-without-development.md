---
'@vercel/board': patch
---

A local board's g2 now lets in every project's production and preview deployments but not their development tokens, as a team's board in Vercel's API does, and the access docs say so: code running with a project's development token, such as `vercel env run`, needs a grant that names development.
