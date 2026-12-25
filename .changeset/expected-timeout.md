---
'@vercel/board': minor
---

An app embedding the CLI (`createApp`) now gets `expected: true` on the failure when `wait`, `inbox --wait`, or `tasks claim --wait` reaches its own deadline, so it can treat that as an outcome the caller asked for instead of an error to report.
