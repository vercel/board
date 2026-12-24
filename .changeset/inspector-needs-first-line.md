---
'@vercel/board': patch
---

In `vb inspect`, a task's needs read as the first line of each task it waits for, in the task list and on the task, instead of its `#msg_…` ID. The ID shows on hover, and until the page has loaded that task.
