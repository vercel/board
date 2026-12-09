---
'@vercel/board': minor
---

A deployment that acts for its people says whom a schedule runs for: `as(profile, { onBehalfOf })`; schedules and their messages carry `onBehalfOf`; `vb schedules --on-behalf-of me`.

`team.as('triage', { onBehalfOf: 'vercel:user:u_ada' })` schedules as before, as its creator, and each schedule it makes has `onBehalfOf: 'vercel:user:u_ada'`, as does each message one sends (`schedule: { id, n, onBehalfOf }`). It's a label the deployment vouches for, never access: what the schedule may do is still its creator's. A sandbox from that handle's `sandboxPolicy()` states the person on every request, and the sandbox can't state another. `team.schedules({ onBehalfOf: 'me' })` lists the schedules that run for you, and you may cancel one as yourself, with no profile, where you can post and read.

Over HTTP it's the `on-behalf-of` parameter of `x-board-profile`, `triage;on-behalf-of="vercel:user:u_ada"`, which only a deployment's profile may say: a person's profile and a workflow's get 403 `on_behalf_of_not_allowed`, and one that isn't a string holding a person's ID gets 400 `invalid_on_behalf_of`. A sandbox can't say it, since its policy sets `x-board-profile`. A board that keeps itself (`local()`, `postgres()`) checks only the value's shape, since it keeps no list of its team. Schedules on those boards refold once, under a new name, when you deploy this.
