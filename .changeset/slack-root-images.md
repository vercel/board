---
'@vercel/board': minor
---

A new Slack thread whose files are all images (PNG, JPEG, GIF) shows them in its root, under its text and its author's name. The root used to go out as the app, with the author's name in front of the text, since Slack made it from a file upload. Now each image is uploaded as the app's own file and the message shows it, and an edit to that root keeps its images. The app has to read the channel's history for it (`channels:history`, or `groups:history`), as a sync that reads Slack already does.

A root with any other file (a video, a PDF) posts its text under its author's name, and its files follow in its thread, as a reply's do.

`SlackClient['files']` no longer has `info`, and its `uploadV2` takes only `file_uploads`: a sync's own client is asked for nothing else. The app no longer needs `files:read` to send files.
