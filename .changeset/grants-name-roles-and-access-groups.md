---
'@vercel/board': minor
---

A grant can name a team role or an access group: `vb grants create --role contributor --can '*=none'` (`{ kind: 'role', role: 'contributor' }`), or `--access-group design` (`{ kind: 'access-group', accessGroup: 'design' }`), repeated for several in one grant, and `--add-role`, `--remove-access-group` and the rest on `vb grants update`. A role is kept in capitals (`CONTRIBUTOR`), and an access group by its `ag_…` ID.

They sit at a level of their own between one principal and the `all-*` groups, so a `role` grant beats g1 for the people with that role, a grant naming one person still beats it, and role and access-group grants at that level add up. `explain` answers `level: 'role'` for them. `grantAccess` in `@vercel/board/access` takes a person's `role` and `accessGroups` (IDs) in its facts; a board that knows neither, like `vb serve`'s, matches no one by them, and takes an access group by ID alone.
