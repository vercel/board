---
'@vercel/board': minor
---

`vb sync <channel> vercel --event <event>` has Vercel's board bring your team's own Vercel events into a channel, with no deployment and no webhook of yours: `vb sync deploys vercel --event deployment.error --project web --environment production`. `--event` names each event as Vercel's webhooks do, `--project` keeps one project's (every project's without it), `--environment` keeps the deployments of one environment, and `--raw` attaches each event as `event.json`. `vb syncs` lists it as the command that made it, and `vb sync remove` stops it. From code it is `team.createSync({ channel, source: 'vercel', vercel: { events, projects, environment, raw } })`, and a sync's `vercel` says what it brings in, its projects by ID.
