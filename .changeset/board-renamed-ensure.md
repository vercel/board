---
'@vercel/board': minor
---

On Vercel's board, ensuring a board by the name it had before it was renamed in the last 7 days (`board({ name })`, or `vb --name <old> --ensure`) fails with 409 `board_renamed`, `the board ops was renamed to platform.`, instead of making a new, empty board under the old name. Its hint says to use the new name wherever the old one is set: `--name`, `BOARD_NAME`, or `board({ name })`. The CLI's `--json` failure has `reason: "board_renamed"`.
