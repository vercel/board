---
'@vercel/board': minor
---

`connector()` takes a reader, `read`, which says what each of a connector's events is on the board before your function runs: the thread it belongs to, who did it, and what it says. With one, a service's events about the same thing share a thread: `connector('jira/acme', into('issues'), { read: jiraEvents })`, with `jiraEvents` from `@vercel/board/sync-jira`, lands each issue as one thread, as `jira()` does. A reader of your own is a `ConnectReader`: `(delivery, channel) => ExternalEvent[]`. `platform` names the platform its authors are users of, when the connector's name doesn't start with it.

A sync function on `connector()` now reads an event by its `kind`, as on every other sync: `ConnectEvent` is a `message` unless a reader made something else of it, so narrow on `sync.event.kind` before reading `sync.event.text`. `sync.event.name` and `sync.event.raw` are on every kind.
