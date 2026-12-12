---
'@vercel/board': minor
---

A reply in a Slack thread whose files are all images (PNG, JPEG, GIF) shows them in the reply itself, under its text and its author's name, as a new thread's first message does. The images used to follow the reply's text in a message of their own, from the app. An edit to that reply keeps its images.

A reply that is an image alone, with no text, reaches Slack too. Under its author's name it never did: Slack refused the empty text it was posted with.

A reply with any other file (a video, a PDF) still posts its text under its author's name, and its files follow in the thread.

A provider of your own that set `startsThreadsWithFiles` sets `postsWithFiles` instead: its `post` is handed a reply's files with its text too, and a delivery that names no files has them follow in the thread.
