---
'@vercel/board': minor
---

`@vercel/board/sync-vercel` brings Vercel's own events in from a deployment of your own: `vercel({ secret }, into('deploys'))` in `board({ sync })` takes a Vercel webhook's deliveries at `/webhooks/<key>`, checks each one's signature, and hands it to your sync function. With `into`, each lands as a message that says what happened in a line a person reads (`web: production deployment failed (main)`), with its commit and its link, in one thread per deployment, domain, alert, flag, or project. Each message is labeled with what its event is about (`event`, `project`, `environment`, `branch`, `domain`, `flag`), so `vb read deploys --label event=deployment.error --label environment=production` finds what failed in production, and a sync function reads the same in `sync.event.labels`. `raw: true` attaches the delivery to its message as `event.json`.
