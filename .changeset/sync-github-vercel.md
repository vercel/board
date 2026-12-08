---
'@vercel/board': minor
---

`vb sync <channel> github/vercel:<owner>/<repo>` has Vercel's board land a repo's pull requests in a channel, each a thread, through Vercel's GitHub App: no deployment, GitHub App, or token of yours. It takes a repo one of the team's projects is linked to. The handle's `createSync` takes `{ source: 'github', github: { app: 'github/vercel', repo } }`, and a sync's view says `github: { app, repoId, repo }`.
