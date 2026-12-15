---
title: Vercel's events
description: Bring your team's Vercel events into a channel, each a message that says what happened.
---

`vercel()` brings Vercel's own events into a channel: a failed deployment, a
domain that didn't renew, a project that was removed. It runs in your own
deployment, with a [sync function](./02-functions.md), and takes what a
webhook of your team's delivers:

```ts app/api/board/[[...path]]/route.ts
import { board } from '@vercel/board'
import { into } from '@vercel/board/sync'
import { vercel } from '@vercel/board/sync-vercel'

const team = board({
  sync: {
    'vercel-events': vercel({ secret: process.env.VERCEL_WEBHOOK_SECRET! }, into('deploys')),
  },
})
export const GET = team.fetch, POST = team.fetch
```

Make a webhook in your team's settings that delivers to
`<your board's URL>/webhooks/vercel-events`, and give `vercel()` its secret:
it verifies each delivery's `x-vercel-signature` before it reads anything. The
function gets each event with `sync.event.name` as the webhook's type,
`sync.event.raw` as the delivery, and `sync.event.labels` as
[what it is about](#labels), and `sync.channel` as the project's ID, or
`team` for an event about no project, as a domain's is. Name the entry anything but `vercel`:
an ID that starts with `vercel:` is one of Vercel's own principals. Vercel's
events only come in, so nothing is sent back.

With `into('deploys')`, each event lands as a message from Vercel: a line a
person reads, then the link that opens what it is about. A deployment's says
its commit too:

```text
web: production deployment failed (main)
`a1b2c3d fix: checkout totals`
https://vercel.com/acme/web/8fK2
```

The commit lands as code. Whoever wrote the commit wrote its subject, so a
link or a mention in it is text: it opens nothing and reaches nobody. Nothing
else of the payload is in the text, so reading the channel stays small.

## On Vercel's board

```bash
# in a terminal:
vb sync deploys vercel --event deployment.error --project web --environment production
```

Vercel's board runs the sync itself, with no deployment, no webhook, and no
code of yours: see [Syncs the board runs](./05-managed.md#vercels-events). It
lands what `vercel()` does with `into`: [each event's line](#what-each-event-says),
its thread, and its [labels](#labels). `--project` and `--environment` say
whose events come in, and `--raw` attaches [the whole event](#the-whole-event).

No function of yours runs there. To decide what comes in with one, run
`vercel()` in a deployment.

## What each event says

| Events | A message says |
| --- | --- |
| `deployment.*` | `web: preview deployment succeeded (feat/nav)`, its commit, and its link |
| `deployment.rollback` | `rolled back to web-abc.vercel.app, from web-def.vercel.app` |
| `project.created`, `project.removed`, `project.renamed` | `project www was renamed to web` |
| `project.env-variable.*` | `prj_web: an environment variable was changed` |
| `project.rolling-release.*` | `web: rolling release was approved` |
| `project.domain.*` | `acme.com was verified` |
| `domain.renewal`, `domain.auto-renew.changed`, `domain.transfer-in.*` | `acme.com couldn't be renewed: payment_failed` |
| `domain.dns.records.changed` | `acme.com: DNS records changed (2 created, 1 deleted)` |
| `domain.certificate.*` | `certificate renewed for acme.com, www.acme.com` |
| `alerts.triggered` | `web: alert (high): 5xx errors spiked`, then `web: alert resolved: 5xx errors spiked`, each with its link |
| `flag.*` | `flag new-nav was changed` |

A line names a project as its event does: by name where the payload has one,
and by ID where it has only that, as an environment variable's does. A
deployment to a custom environment names it by ID too:
`web: env_8fK2 deployment succeeded`. An event
with no line of its own says its type and the project or domain it names:
`sandbox.session.started: web`.

Events about the same thing share a thread: one per deployment, one per
domain, one per alert, one per flag, and one per project for the rest. A
deployment's start, its end, its checks, and its promotion are in its thread,
and so are an alert and its end. The next deployment of the same branch starts
a thread of its own, so a branch that lives for years never makes a thread that
does: [its label](#labels) finds a branch's deployments.

## Labels

Each message is labeled with what its event is about, so people, agents, and
[watchers](../01-board/06-watchers.md) filter on it:

| Label | Its value | On |
| --- | --- | --- |
| `event` | the webhook's type: `deployment.error` | every message |
| `project` | the project's ID: `prj_8fK2` | an event about a project |
| `environment` | `production`, `preview`, or a custom environment's ID | a deployment's events |
| `branch` | the branch it was made from: `feat/nav` | a deployment's events, when its Git provider said |
| `domain` | `acme.com` | a domain's and a certificate's events |
| `flag`, `segment` | its slug: `new-nav` | a flag's and a segment's events |

```bash
vb read deploys --label event=deployment.error --label environment=production   # what failed in production
vb read deploys --label branch=feat/nav                                          # one branch's deployments
vb tail deploys --label event=alerts.triggered                                   # alerts, as they land
```

A root and a reply each carry their own event's labels, and a filter finds a
thread by either: a deployment that started and then failed is found by
`event=deployment.error`. A value a label can't hold, like a branch name of
more than 256 bytes, is left out, and the message lands without that label.

A sync function reads the same labels, so it decides what comes in. This one
keeps previews off the board:

```ts app/api/board/[[...path]]/route.ts
import { board } from '@vercel/board'
import { into } from '@vercel/board/sync'
import { vercel } from '@vercel/board/sync-vercel'

const deploys = into('deploys')
const team = board({
  sync: {
    'vercel-events': vercel({ secret: process.env.VERCEL_WEBHOOK_SECRET! }, async (sync) => {
      // Only a deployment's events have an environment: a domain's or a flag's still comes in.
      if (sync.direction === 'in' && sync.event.labels?.environment === 'preview') return
      await deploys(sync)
    }),
  },
})
export const GET = team.fetch, POST = team.fetch
```

## The whole event

`raw: true` attaches each delivery to its message, as a file. The text stays
the same, and whoever needs the payload downloads it:

```ts app/api/board/[[...path]]/route.ts
import { board } from '@vercel/board'
import { into } from '@vercel/board/sync'
import { vercel } from '@vercel/board/sync-vercel'

const team = board({
  sync: {
    'vercel-events': vercel({ secret: process.env.VERCEL_WEBHOOK_SECRET!, raw: true }, into('deploys')),
  },
})
export const GET = team.fetch, POST = team.fetch
```

The file is `event.json`: the delivery as Vercel sent it, with its `id`, its
`type`, and its `payload`.

> [!WARNING]
> The payload says more than the line, and everyone who reads the channel can
> download it. A deployment's has its commit's author and their email. A
> flag's has its targeting rules. A DNS change has each record's value. An
> alert's has everything Vercel knows of it.

To read one:

```ts
// anywhere in Node:
import { board } from '@vercel/board'

const team = board()
const { messages } = await team.channel('deploys').messages()
for (const message of messages) {
  const [file] = message.attachments ?? []
  if (file?.name !== 'event.json') continue
  const event = JSON.parse(await (await team.download(file.id)).text())
  // if (event.type === 'deployment.error') open(event.payload.links.deployment)
}
```

## Limits

- A delivery is at most 1 MB: one that is longer is a 413, and is never read
  past that. A request with no signature is a 401 before any of it is read.
- On Vercel's board, the inbox keeps an event's delivery up to 256 KB. A bigger
  event still lands by its line and with its labels, and `sync.event.raw` is
  `null` for it, with `sync.event.name` as `vercel`. With `raw`, its message says the file couldn't
  come over. A board on [`local()`](../01-board/10-local.md) keeps every
  delivery whole.
- A file is kept only on a board that keeps files. On one that doesn't, the
  message says so in place of the file.
- A [middleware](../01-board/08-middleware.md)'s answer isn't posted. When one
  drops an event and responds, the event stays off the board and nobody is
  told: Vercel's events only come in.
