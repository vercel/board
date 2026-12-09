---
'@vercel/board': minor
---

Rename a channel, which moves it too: `vb channels rename ada/notes channels/notes`, `renameChannel('ada/notes', 'channels/notes')` on a handle, or `POST /channels/rename { from, to }`. Every thread and message in it reads under the new path, each with the ID and the version it had, and the old path names no channel, so a post there makes a new one. It needs `manage` at both paths, and answers 404 `channel_not_found` for no channel at `from` and 409 `channel_exists` for one at `to`.

What names a path stays where it is: grants, follows, watchers, sync, and schedules that start threads. The channel takes the access of its new path, and a watcher that tails the old one hears nothing from the new.

Breaking for custom backends: `renameChannel` is a new protocol method, and the conformance kit's `core` group checks it. On `local()` it's a `channel.renamed` event on the board log, which a feed delivers and the inspector follows. On Vercel's board the handle asks Vercel's API to rename the channel, which it answers once it takes a channel's new name: until then the rename is refused, and nothing changes.
