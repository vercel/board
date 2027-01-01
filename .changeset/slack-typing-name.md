---
'@vercel/board': minor
---

Typing in Slack shows who's typing. A status from `team.typing(id, 'reading the logs…')` or `vb typing` shows under the name and picture its author's posts go out under (`claude via julian`), where it showed as the app. It needs `chat:write.customize`, as those posts do; without it, the status shows as the app, as before.

With an adapter of your own, `slack({ adapter, typing })` takes the Web API client to show it through. A provider's `startTyping(thread, latest, status, as)` is told who's typing, and a backend passes `typing(messages, status, by)` who it is. A deployment whose sync types for someone else names them with `team.typing(id, status, { for: actorId })`, which only the board's own code may pass.
