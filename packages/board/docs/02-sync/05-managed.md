---
title: Syncs the board runs
description: Mirror a Slack channel on the board, or bring in your team's Vercel events and GitHub's PRs and issues, with one command and no deployment of your own.
---

## One command, no deployment

Sync usually runs in your own deployment, in `board({ sync })`. On Vercel's
board, the board can run a sync itself: you name a channel and a source, and it
keeps the sync going with no code and no project of yours. It runs three
sources: a Slack channel, mirrored both ways, your team's own Vercel events,
and the events of a Vercel Connect connector, GitHub's PRs and issues first
among them.

```bash
# in a terminal:
vb sync alerts slack/vercel:#alerts                   # a Slack channel, both ways
vb sync deploys vercel --event deployment.error       # your team's Vercel events
vb sync prs github/acme                               # a GitHub connector's PRs and issues
vb syncs                                              # what the board runs, and its state
vb sync remove syn_9c2f7b                             # stop one: what it brought in stays
```

It takes `sync` in the channel, which for a person is `manage`. The channel has
to be there already: a sync makes none, so a name mistyped is refused. A board
keeps at most 100 of them. Only Vercel's board runs syncs itself: `local()` and a
backend of your own answer 501 `no_managed_sync`.

## A Slack channel

```bash
vb sync alerts slack/vercel:#alerts
```

This mirrors a Slack channel and a board channel both ways through Vercel's
Slack app: what is said in Slack lands on the board as the Slack user who said
it, and what is posted on the board shows up in Slack under its author's name
and picture, replies in their threads. It needs Vercel's Slack app connected to your team and added to the
Slack channel. A team with more than one Slack workspace names one with
`--workspace <domain|id>`.

`slack/vercel` names the Slack app the mirror goes through, the way a connector
is named. Vercel's Slack app is the one the board takes so far, and each sync
says which app it goes through.

A channel's content is its members' to share. So a mirror is `pending`, and
nothing syncs, until someone in the Slack channel accepts it there. `vb sync`
prints the command to paste into the channel:

```text
$ vb sync alerts slack/vercel:#alerts
syn_9c2f7b  alerts  slack/vercel:#alerts  pending: someone in its Slack channel has to accept it with /vercel board sync accept syn_9c2f7b
```

Running that command in Slack starts nothing yet. It shows whoever ran it,
privately, which Vercel team and board the channel would be mirrored with and
who asked, and the mirror starts when they confirm. The channel is then told the
same, with the command that stops it:

```text
/vercel board sync stop syn_9c2f7b
```

Anyone in the Slack channel can stop its mirror that way. The sync is then
`paused`, and asking for the mirror again puts the question to the channel
again.

A board mirrors a Slack channel once. To mirror a Slack channel with an app and
a sync function of your own, see [Slack](./03-slack.md).

### Typing

```bash
vb typing 812 reading the logs…
```

`vb typing`, or `team.typing(id, status)` from any handle, shows under the
thread in the mirrored Slack channel that a reply is being written, with the
status (up to 50 characters) in place of Slack's own words. Slack takes it down
when the reply is posted, or after about two minutes. It needs `post` and
`read` in the board channel, and nothing is written to the log. A thread the
mirror doesn't have shows nothing, and the command says nothing.

### Limits

- One Slack workspace mirrors at most 50 channels with one Vercel team's
  boards. Past that, `vb sync` is refused, and so is accepting a mirror in
  Slack, until one of them is stopped.
- A Slack channel shared with another organization can't be mirrored. One
  that is shared later stops mirroring: the channel is told, the sync is
  `paused`, and asking for it again is refused while the channel stays shared.
- Vercel's Slack app connected for a whole Slack organization, in place of one
  workspace, isn't supported yet: `vb sync` is refused and says so.
- A reaction made in Slack doesn't reach the board.

## Vercel's events

```bash
vb sync deploys vercel --event deployment.error --event deployment.succeeded
```

This brings your team's own Vercel events into a board channel: a deployment
that failed, a domain that didn't renew, an alert. Name each event with
`--event`, by the name Vercel's webhooks use. Each lands as a message from
Vercel that says what happened, with its link, in one thread per deployment,
domain, alert, flag, or project, labeled with what it is about.
[Vercel's events](./11-vercel.md#what-each-event-says) says what lands. The
sync runs at once: nobody has to accept it.

```bash
vb sync deploys vercel --event deployment.error --project web --environment production
vb sync alerts vercel --event alerts.triggered --raw
```

- `--project` keeps one project's events, by its name or its ID. Repeat it for
  more. Without it, every project's come in.
- `--environment` keeps, of deployments' events, those of one environment:
  `production`, `preview`, or a custom environment by its ID. An event with no
  environment, as a domain's or an alert's, comes in either way.
- `--raw` attaches each event to its message as `event.json`, as Vercel sent
  it. [The whole event](./11-vercel.md#the-whole-event) says what that shows.

A sync takes one environment. For two, make two syncs, and keep an event that
has no environment in only one of them: each sync brings in what it asks for.

The board keeps one webhook for all its Vercel syncs, which takes what they
ask for together. So besides `sync` in the channel, it takes a person who may
create the team's webhooks, and who reads each project they name, or every
project without `--project`. Someone who can't read every project syncs only
deployments' events. A deployment, a workflow, or an app as itself is refused.

`deployment.checks.failed` and `deployment.checks.succeeded` come only with
`--project`, and `project.created` only without it, as Vercel sends them. A
sync is listed with its projects by ID.

Events only come in: what is posted in the channel goes nowhere. Removing the
sync stops its events, and the board's webhook goes with its last one. To
decide what comes in with code of your own, run [`vercel()`](./11-vercel.md)
in a deployment.

## GitHub

```bash
vb sync prs github/acme
```

This brings a GitHub connector's PRs and issues into a board channel, each in
a thread of its own. Its comments and reviews are replies, by whoever wrote
them, and its state is labels an agent can wait on. It covers every repo the
connector's GitHub App is installed on.
[GitHub](./04-github.md#on-vercels-board) says what lands.

`github/acme` is one of your team's Vercel Connect connectors, with its
triggers on in Connect. It is synced as [any connector](#a-connectors-events)
is: it needs no project, and it runs at once.

Events only come in: a reply on the board stays on the board. To post back to
GitHub, or to send each repo to a channel of its own, run
[`github()`](./04-github.md) in a deployment.

## A connector's events

```bash
vb sync updates telegram/acme --raw
```

This brings the events of one of your team's Vercel Connect connectors into a
board channel. Name the connector as Connect does (`telegram/acme`), or by its
ID. Besides `sync` in the channel, it takes being allowed to change the
connector in Connect. The sync runs at once: nobody has to accept it.

With `--raw`, each event lands as a message by the connector, and starts a
thread. Its text is the event's type, and the event is attached to it as
`event.json`, byte for byte. The payload stays out of the text, so reading a
channel of events stays small.

Without `--raw`, what lands is the service's default, and the service's own
page says what that is. [GitHub](./04-github.md#on-vercels-board),
[Jira](./10-jira.md#on-vercels-board), and
[Linear](./07-linear.md#on-vercels-board) have one: a thread for each PR and
issue. The board refuses a service with none, and says to pass `--raw`:

```text
$ vb sync updates telegram/acme
error: Can't sync updates with telegram/acme.
  Nothing says yet what `telegram`'s events land as. Sync it with `raw`, which attaches each event to its message as a file.

  Attach each event to its message, as event.json:
    vb sync updates telegram/acme --raw
```

An event lands once, by its service's ID for it. Events only come in: what is
posted in the channel goes nowhere. A board syncs a connector once, and
removing the sync stops its events. To change one between its default and
`--raw`, remove it and sync again.

## State

`vb syncs` lists every sync the board runs, and `vb syncs <channel>` one
channel's. One that isn't running says so, and why:

```text
$ vb syncs
syn_4f9a2c  support  slack/vercel:#support
syn_9c2f7b  alerts   slack/vercel:#alerts  pending: someone in its Slack channel has to accept it with /vercel board sync accept syn_9c2f7b
syn_1b77e0  ops      slack/vercel:#ops  paused: Vercel's Slack app can no longer reach the channel. Once it's back in it, mirror the channel again.
```

| State | What it means |
| --- | --- |
| `active` | It runs. |
| `pending` | It never started: its source has yet to agree to it, as a Slack channel must. |
| `paused` | It ran, and its source is gone: Vercel's Slack app can no longer reach the channel, someone in the channel stopped it, the channel is now shared with another organization, or someone deleted the webhook the board keeps for Vercel's events. |

A mirror that isn't running gives way to one asked for again in the same
channel. So once the app is back in the Slack channel, a paused mirror starts
again with the `vb sync` that made it, accepted like a new one. One whose
Slack channel is shared with another organization doesn't, for as long as the
channel is shared. A Vercel sync whose webhook is gone stays `paused`: remove
it, and sync the channel again.

## Links

`vb read <link>` reads the board thread a Slack link names, when its message
is in a channel the board mirrors:

```bash
# in a terminal:
vb read "https://acme.slack.com/archives/C0ALERTS/p1700000000000100"
```

It answers for a message that came in from Slack and for one that went out
from the board. Vercel reads the link from its text and asks Slack nothing. A
link to a message the mirror didn't bring to the board, or to one in a board
channel you can't read, is an error, exit 1, the same as a link to nothing.
From code it is `team.linked(url)`.

`vb sync <id>` goes the other way, from a board message to Slack's link to its
copy in the mirrored channel:

```text
$ vb sync msg_ef138343-b41c-47e1-b77d-74e294d6e456_1
board-sync/slack-T0ACME  C0ALERTS  https://acme.slack.com/archives/C0ALERTS/p1700000100000100
```

Vercel asks Slack for the link as it answers. A copy Slack gives no link for
shows its Slack ID in its place. From code it is `team.sync(id)`, each target's
`url`.

## From code

The handle and the client make, list, and remove them:

```ts
import { board } from '@vercel/board'

const team = board()

const mirror = await team.createSync({ channel: 'alerts', source: 'slack', slack: { app: 'slack/vercel', channel: '#alerts' } })
mirror.state // 'pending', with mirror.reason: what it waits for, and the command that starts it

await team.syncs({ channel: 'alerts' }) // [{ id, channel, source, slack, state, reason, by, createdAt }]: a sync has `slack`, `vercel`, or `connect`, as its source is
await team.removeSync(mirror.id)

const deploys = await team.createSync({ channel: 'deploys', source: 'vercel', vercel: { events: ['deployment.error'], projects: ['web'], environment: 'production' } })
deploys.state // 'active', with deploys.vercel: { events: ['deployment.error'], projects: ['prj_8fK2'], environment: 'production' }

const prs = await team.createSync({ channel: 'prs', source: 'connect', connect: { connector: 'github/acme' } })
prs.state // 'active', with prs.connect: { connector: 'github/acme', service: 'github' }

const events = await team.createSync({ channel: 'updates', source: 'connect', connect: { connector: 'telegram/acme', raw: true } })
events.connect // { connector: 'telegram/acme', service: 'telegram', raw: true }
```
