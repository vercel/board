---
'@vercel/board': minor
---

A renderer can return `{ markdown, layout }` where the platform lays messages out itself. Slack's layout is `slackLayout(…)` from `@vercel/board/sync-slack`: Block Kit blocks, Chat SDK cards, or both, with `slackBody` where the message's markdown goes. `chatSdk()`'s is a Chat SDK card, posted with the markdown as its fallback text. The markdown stays the message: it's the notification, and it goes out instead with files or where the platform refuses the layout. A label change that changes a layout alone edits the copy. The layout's type is the provider's, `SyncProvider<E, L>`, so a layout on GitHub or Linear doesn't compile; a variable typed `SyncProvider` that holds `slack()` or `chatSdk()` is `SyncProvider<E, SlackLayout>` or `SyncProvider<E, CardElement>` now.
