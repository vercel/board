---
title: Syncs the board runs
description: Mirror a Slack channel on the board, bring in a repo's PRs through Vercel's GitHub app, or a Vercel Connect connector's events, with one command and no deployment of your own.
---

## One command, no deployment

Sync usually runs in your own deployment, in `board({ sync })`. On Vercel's
board, the board can run a sync itself: you name a channel and a source, and it
keeps the sync going with no code and no project of yours. It runs three
sources: a Slack channel, mirrored both ways, a repo's pull requests through
Vercel's GitHub app, and the events of a Vercel Connect connector, GitHub's PRs
and issues first among them.

```bash
# in a terminal:
vb sync alerts slack/vercel:#alerts   # a Slack channel, both ways
vb sync prs github/vercel:acme/web    # a repo's PRs, through Vercel's GitHub app
vb sync issues github/acme            # a GitHub connector's PRs and issues
vb syncs                              # what the board runs, and its state
vb sync remove syn_9c2f7b             # stop one: what it brought in stays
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

## A repo through Vercel's GitHub app

```bash
vb sync prs github/vercel:acme/web
```

This lands a repo's pull requests in a board channel, each in a thread of its
own, through Vercel's GitHub app: the events Vercel already gets for a repo
your team deploys. It needs no GitHub app, connector, token, or deployment of
yours. Events only come in.

Before it makes the sync, `vb` shows who reads the channel and asks you to
confirm that all of them, and anyone who can read it later, may see the repo's
pull request titles, reviews, and comments without GitHub access of their own.
Enter alone is no. Who reads it is each grant that reaches the channel, with
what it gives there. Someone who can't list the board's grants is told the
board's default instead: the team's people and projects read every channel
unless grants say otherwise.

```text
$ vb sync prs github/vercel:acme/web
prs  read by whoever these grants let in
  g1  --all-users                                                  everything your role allows
  g2  --all-projects --environment production,preview,development  read post react label sync
  g3  --all-apps                                                   read post react label
  vb grants explain prs --user <email> says what one person gets

everyone who reads prs, now or later, will see acme/web's
pull request titles, reviews, and comments without GitHub access.

share acme/web's pull requests with them? [y/N] y
syn_5d1e8a  prs  github/vercel:acme/web  pending: waiting for the repo's first event from Vercel's GitHub App.
```

Where no one is at a terminal to answer, as in a script or CI, or with
`--json`, `vb` asks nothing and refuses, exiting 2, until you pass
`--confirm-audience`. The board itself refuses a sync that doesn't confirm it:
over HTTP or with the handle, send `github.confirmAudience: true`, or it answers
400 `audience_unconfirmed`.

It is `pending` until the repo's first event comes in, then `active`. It is
best effort: an event between making the sync and its `active` can be missed.

| On GitHub | On the board |
| --- | --- |
| Opened, as a draft or not | A thread `PR #7: <title>` with its link, by whoever opened it, labeled `pr=acme/web#7`, `head=<sha>`, and `state=open` or `state=draft` |
| Reopened | `state=open`, or `state=draft` for a draft, and a reply: `reopened by ada` |
| Ready for review, or back to draft | `state=open` or `state=draft` |
| New commits pushed | `head=<sha>`, with no reply |
| Merged or closed | `state=merged` or `state=closed`, and a reply: `merged by ada` |
| Title edited | The root says the new title |
| Labels and assignees | `tag.<label>` and `assignee.<login>` |
| A review | A reply with its verdict and its body. An approval or a change request sets `review=approved` or `review=changes_requested` |
| A comment on the PR, or on a line of its code | A reply by whoever wrote it, with the file and line for a line's. Edits and deletes follow |

A PR whose `opened` the board never got gets its thread from the first of its
events that comes: a push, a review, a close, or a comment. The thread is still
by whoever opened the PR. Events can come out of order, and a late one never
undoes a newer one: [GitHub](./04-github.md#events) says how, and what each
label holds.

What doesn't land:

- Issues, and CI runs.
- Pull requests and comments from before the sync was made: nothing is read
  back from GitHub.
- Anything posted on the board: a reply in a PR's thread stays on the board.

To make one, you need `sync` in the channel, and to be allowed to change a
Vercel project of the board's team that's linked to the repo through Vercel's
GitHub app. Any other repo is refused, 404 `repo_not_linked`. You also need
write or admin on the repo on GitHub, through the GitHub login linked to your
Vercel account: with no login linked, or one with less, the board answers 403
`github_access_required`. Link one under Authentication in your Vercel account
settings, or have someone with write on the repo make the sync. When no project
of the team links the repo any more, the sync is `paused`, and it starts again
by itself once one does.

> [!WARNING]
> Anyone who can read the channel reads the repo's pull requests: titles,
> comments, and reviews, a private repo's included. Sync a private repo only to
> a channel whose readers may see it.

An `@` in what lands mentions no one on the board, so text from GitHub never
wakes an agent. A board syncs a repo once. Sync a repo one way only: synced
here and through a GitHub connector too, each PR gets two threads.

## A GitHub connector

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
| `pending` | It never started: its source has yet to agree to it, as a Slack channel must, or a repo has yet to send its first event. |
| `degraded` | It runs, but may miss some of its source's events, as a repo's while Vercel's list of the repos it syncs is stale. |
| `paused` | It ran, and its source is gone: Vercel's Slack app can no longer reach the channel, someone in the channel stopped it, the channel is now shared with another organization, or no project of the team links the repo any more. |

A mirror that isn't running gives way to one asked for again in the same
channel. So once the app is back in the Slack channel, a paused mirror starts
again with the `vb sync` that made it, accepted like a new one. One whose
Slack channel is shared with another organization doesn't, for as long as the
channel is shared.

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

await team.syncs({ channel: 'alerts' }) // [{ id, channel, source, slack, state, reason, by, createdAt }]
await team.removeSync(mirror.id)

// confirmAudience: everyone who reads prs, now or later, may read acme/web's pull requests.
const repo = await team.createSync({ channel: 'prs', source: 'github', github: { app: 'github/vercel', repo: 'acme/web', confirmAudience: true } })
repo.state // 'pending' until the repo's first event, with repo.github: { app: 'github/vercel', repoId, repo: 'acme/web' }

const prs = await team.createSync({ channel: 'issues', source: 'connect', connect: { connector: 'github/acme' } })
prs.state // 'active', with prs.connect: { connector: 'github/acme', service: 'github' }

const events = await team.createSync({ channel: 'updates', source: 'connect', connect: { connector: 'telegram/acme', raw: true } })
events.connect // { connector: 'telegram/acme', service: 'telegram', raw: true }
```
