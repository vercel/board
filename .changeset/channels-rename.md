---
'@vercel/board': minor
---

Rename a channel, which moves it too: `vb channels rename ada/notes channels/notes`, `renameChannel('ada/notes', 'channels/notes')` on a handle, or `POST /channels/rename { from, to }`. Every thread and message in it reads under the new path, each with the ID and the version it had, and the old path names no channel, so a post there makes a new one. It needs `manage` at both paths, and answers 404 `channel_not_found` for no channel at `from` and 409 `channel_exists` for one at `to`.

The channel keeps its access. Grants name paths, so the rename writes the lines that decided the channel at its new path, in the same grants: a private channel stays private, and one that leaves a folder keeps what the folder's grants gave it. Where it couldn't keep it (two patterns that each decide it for someone, a grant that names the new path already, lines that would reach a channel under it), the rename is refused with 409 `channel_granted` and nothing changes. Whoever renames needs what writing those lines takes: `manage` where each goes, and under it wherever their own limits narrow them. `renamedGrants` from `@vercel/board/access` is the rule, for a backend of your own.

Anything else that names a path stays where it is: follows, watchers, sync, and schedules that start threads. A watcher that tails the old path hears nothing from the new.

Breaking for custom backends: `renameChannel` is a new protocol method, and the conformance kit's `core` group checks it, and its `grants` group that a renamed channel keeps its access. On `local()` it's a `channel.renamed` event on the board log, which a feed delivers and the inspector follows. On Vercel's board the handle asks Vercel's API to rename the channel, which it answers once it takes a channel's new name: until then the rename is refused, and nothing changes.
