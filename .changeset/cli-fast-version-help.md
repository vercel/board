---
'@vercel/board': patch
---

`board --version` and help now answer without loading the CLI or board: cold start drops from about 130ms to about 30ms for `--version`, root help, `help <command>`, and `<command> --help`.
