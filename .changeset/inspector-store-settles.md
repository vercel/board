---
'@vercel/board': patch
---

In the inspector, an optimistic edit, reaction, or label now settles as soon as the board shows a later change in its same place, instead of sticking over it until the overlay times out. A message stays in its renamed channel when a snapshot from before the rename lands after it, a delete clears labels, attachments, and links as the board's does, and a task claim's token never enters the page's state.
