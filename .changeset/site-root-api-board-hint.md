---
'@vercel/board': patch
---

A board URL that answers 404 where a board would be, like a site's root (`--url https://example.com`), now fails with `board_not_found` and a hint naming `<url>/api/board`, where an app's `board()` answers, for every command. It used to suggest rerunning with `--ensure`, which `--url` can't take, and other commands said only `api_error` with `<url> answered 404`.
