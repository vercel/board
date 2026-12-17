// What a caller may do by a board's grants: plain data in, accesses out, with no I/O, so a board
// and Vercel's API decide the same way. `@vercel/board/access` exports it.
import { compileAccess, decide, NO_LAYERS, over, stacked, union, type Access, type Can, type Layers, type Level, type Matched, type Permission, type WrittenCan } from './access.ts'
import type { GrantPrincipal } from './auth.ts'

/**
 * Who asks, as a verified token says, in the terms grants name them by. A repository's runs are
 * one actor, and so are an issuer's tokens for one `sub`, though a grant may ask more of a token
 * than which actor it's for (a branch, a workflow, another claim). An issuer's token made out to
 * something other than the board carries its `audiences`. With `every`, the caller is
 * every token of its actor at once, whatever each is made out to, and `grantAccess` answers what
 * any of them may do, added up.
 * That's what an actor's inbox is filled by, never what a request is shown.
 */
export type Caller =
  | { kind: 'user'; userId: string }
  | { kind: 'project'; projectId: string; environment: string; teamId?: string }
  | { kind: 'github'; repository: string; repositoryId?: string; workflowRef?: string; ref?: string; event?: string; every?: true }
  | { kind: 'oidc'; issuer: string; claims: Readonly<Record<string, unknown>>; audiences?: readonly string[]; every?: true }
  | { kind: 'app'; clientId: string }

/** A grant as the decision reads it: whom it names, and what it gives where. */
export type DecidingGrant = { readonly principals: readonly GrantPrincipal[]; readonly can: WrittenCan }

/** What decides a caller's access, all of it plain data or a predicate the backend answers. */
export type GrantFacts<G extends DecidingGrant = DecidingGrant> = {
  caller: Caller
  /** The board's grants, as they are, or as a write is about to leave them. */
  grants: readonly G[]
  /** Whether the caller, a user, is a person on the board's team: `all-users` names them, and that lets them in. */
  member?: boolean
  /** Whether the caller, a project, is on the board's team: `all-projects` names it. */
  teamProject?: boolean
  /** Whether the caller, an app, is installed on the board's team: `all-apps` names it. */
  teamApp?: boolean
  /**
   * The most the caller may do anywhere, whatever the grants say: what a backend makes of a
   * person's team role (a viewer is `['read', 'react']`) or an app's scopes. Nothing caps it,
   * without it.
   */
  cap?: readonly Permission[]
  /** A token's `can`, which narrows what the grants give. */
  can?: Can
}

/** Where a matched grant came from: one the board keeps. */
export type GrantSource<G extends DecidingGrant = DecidingGrant> = { grant: G }

/**
 * What an issuer's tokens are made out to, when asked of one kind of them: the board (null), or
 * the audiences they carry. Left out, it's what the caller says, and anything for every token of
 * an actor at once.
 */
type MadeOutTo = readonly string[] | null

/**
 * Whether an issuer's token fits `principal` by what it's made out to. One made out to the board
 * fits any grant on its issuer. One made out to something else fits only a grant that names that
 * audience, so naming one opens it for that grant alone.
 */
function fitsAudience(principal: Extract<GrantPrincipal, { kind: 'oidc' }>, caller: Extract<Caller, { kind: 'oidc' }>, made?: MadeOutTo): boolean {
  // Any token of a subject: a grant that names the subject matches whatever a token is made out to.
  if (made === undefined && caller.every && Object.hasOwn(principal.claims, 'sub')) return true
  const audiences = made === undefined ? (caller.audiences ?? null) : made
  return audiences === null || (principal.audience !== undefined && audiences.includes(principal.audience))
}

/**
 * How close `principal` is to the caller, or null when it doesn't name it: `principal` for its own
 * user, project, repository's runs, issuer's claims, or app; `group` for every person, every
 * project on the team in its environments, or every app on it; `everyone` for everyone. `made`
 * asks it of an issuer's tokens made out to one thing.
 */
export function levelOf(principal: GrantPrincipal, facts: Pick<GrantFacts, 'caller' | 'member' | 'teamProject' | 'teamApp'>, made?: MadeOutTo): Level | null {
  const { caller } = facts
  switch (principal.kind) {
    case 'everyone':
      return 'everyone'
    case 'all-users':
      return caller.kind === 'user' && facts.member === true ? 'group' : null
    case 'user':
      return caller.kind === 'user' && caller.userId === principal.userId ? 'principal' : null
    case 'all-projects':
      return caller.kind === 'project' && facts.teamProject === true && principal.environments.includes(caller.environment) ? 'group' : null
    case 'project':
      // A project the grant knows the team of is that team's: moved to another, whose tokens name
      // that team, it's no longer the grant's. A caller that names no team (a host's, or one
      // stored before the board kept claims) is matched by its ID.
      return caller.kind === 'project' &&
        caller.projectId === principal.projectId &&
        (principal.teamId === undefined || caller.teamId === undefined || caller.teamId === principal.teamId) &&
        principal.environments.includes(caller.environment)
        ? 'principal'
        : null
    case 'github': {
      if (caller.kind !== 'github') return null
      const same = principal.repositoryId !== undefined ? caller.repositoryId === principal.repositoryId : caller.repository === principal.repository
      // Any run of the repository: what a grant asks of one run isn't asked.
      if (caller.every) return same ? 'principal' : null
      // All of workflow_ref, `<repository>/<path>@<ref>`, with the token's own ref: a file named
      // `ci.yml@other.yml` isn't `ci.yml`.
      const workflow = principal.workflow === undefined || (caller.ref !== undefined && caller.workflowRef === `${caller.repository}/${principal.workflow}@${caller.ref}`)
      const branch = principal.branch === undefined || caller.ref === `refs/heads/${principal.branch}`
      const event = principal.event === undefined || caller.event === principal.event
      return same && workflow && branch && event ? 'principal' : null
    }
    case 'app':
      return caller.kind === 'app' && caller.clientId === principal.clientId ? 'principal' : null
    case 'all-apps':
      return caller.kind === 'app' && facts.teamApp === true ? 'group' : null
    case 'oidc':
      return caller.kind === 'oidc' &&
        caller.issuer === principal.issuer &&
        fitsAudience(principal, caller, made) &&
        Object.entries(principal.claims).every(([name, allowed]) => {
          // Any token of a subject: a grant that names the subject matches by it alone. One that names none is matched as written.
          if (caller.every && name !== 'sub' && Object.hasOwn(principal.claims, 'sub')) return true
          const value = caller.claims[name]
          if (value === undefined) return false
          const given = String(value)
          return (typeof allowed === 'string' ? [allowed] : allowed).some((one) => {
            const prefix = name === 'sub' ? subPrefix(one) : null
            return prefix === null ? given === one : given.startsWith(prefix)
          })
        })
        ? 'principal'
        : null
  }
}

/**
 * What a `sub` pattern matches the start of: `project_path:acme/api:` for `project_path:acme/api:*`.
 * Null for any other value, which matches exactly: a `*` only ends a pattern, right after a `:` or
 * a `/`, so no pattern lets `acme-evil` in for `acme`.
 */
export function subPrefix(value: string): string | null {
  if (!value.endsWith('*')) return null
  const prefix = value.slice(0, -1)
  return /.[:/]$/.test(prefix) && !prefix.includes('*') ? prefix : null
}

const RANK: Record<Level, number> = { principal: 0, group: 1, everyone: 2 }

/** How close `grant` is to the caller, by its closest principal, or null when none names it; without `everyone`, when `own`. `made` asks it of an issuer's tokens made out to one thing. */
function closeness(grant: DecidingGrant, facts: Pick<GrantFacts, 'caller' | 'member' | 'teamProject' | 'teamApp'>, own = false, made?: MadeOutTo): Level | null {
  let best: Level | null = null
  for (const principal of grant.principals) {
    if (own && principal.kind === 'everyone') continue
    const level = levelOf(principal, facts, made)
    if (level !== null && (best === null || RANK[level] < RANK[best])) best = level
  }
  return best
}

/** The grants that name the caller, each as close as its closest principal; without `everyone`'s, when `own`. `made` asks it of an issuer's tokens made out to one thing. */
export function matchedFor<G extends DecidingGrant>(facts: GrantFacts<G>, own = false, made?: MadeOutTo): Matched<GrantSource<G>>[] {
  const matched: Matched<GrantSource<G>>[] = []
  for (const grant of facts.grants) {
    const level = closeness(grant, facts, own, made)
    if (level !== null) matched.push({ level, can: grant.can, source: { grant } })
  }
  return matched
}

/** Whether anything but `everyone` lets the caller in: a grant, or, for a person, the team. */
export function admits<G extends DecidingGrant>(facts: GrantFacts<G>, matched: readonly Matched<GrantSource<G>>[] = matchedFor(facts)): boolean {
  if (facts.caller.kind === 'user' && facts.member === true) return true
  return matched.some((found) => found.level !== 'everyone')
}

/** `access`, capped and narrowed by its token. */
function limited(access: Access, facts: GrantFacts<DecidingGrant>): Access {
  let out = facts.cap === undefined ? access : access.narrow({ '*': [...facts.cap] })
  if (facts.can !== undefined) out = out.narrow(compileAccess(facts.can))
  return out
}

/** The callers a grant names together: every person on the team, every app on it, or every project on it in one environment. */
type Group = {
  /** How many grants name it. */
  grants: number
  /** What those give its members. */
  alone: Layers
  /** The same, over what the grants that name everyone give. */
  all: Layers
}

/**
 * A board's grants as a decision reads them. What the ones that name everyone give, and what the
 * ones that name a group give its members, is the same for every caller: it's worked out once for
 * the list, and a caller's decision puts the grants that name the caller itself over it.
 */
type Read<G extends DecidingGrant> = {
  /** The grants that may name `caller` itself: every grant, unless the list is indexed. */
  naming(caller: Caller): Iterable<G>
  /** What the grants that name everyone give. */
  everyone(): Layers
  /** The group `facts` say the caller is in, with the grants that name it, or null when it's in none. */
  group(facts: GrantFacts<G>): Group | null
}

/** How many groups a list of grants keeps the layers of: there's one for each environment a project asks from. */
const GROUPS_MAX = 32

/** What a principal that names one caller is listed by: what the caller must have the same for the principal to name it. */
function listedBy(principal: Exclude<GrantPrincipal, { kind: 'everyone' | 'all-users' | 'all-projects' | 'all-apps' }>): string {
  switch (principal.kind) {
    case 'user':
      return `user ${principal.userId}`
    case 'project':
      return `project ${principal.projectId}`
    case 'app':
      return `app ${principal.clientId}`
    case 'github':
      return principal.repositoryId !== undefined ? `repository ${principal.repositoryId}` : `repository named ${principal.repository}`
    case 'oidc':
      return `issuer ${principal.issuer}`
  }
}

/** What the principals that could name `caller` are listed by. */
function lookedUpBy(caller: Caller): string[] {
  switch (caller.kind) {
    case 'user':
      return [`user ${caller.userId}`]
    case 'project':
      return [`project ${caller.projectId}`]
    case 'app':
      return [`app ${caller.clientId}`]
    case 'github':
      return [`repository named ${caller.repository}`, ...(caller.repositoryId !== undefined ? [`repository ${caller.repositoryId}`] : [])]
    case 'oidc':
      return [`issuer ${caller.issuer}`]
  }
}

/** `grants` read for decisions: with `indexed`, also listed by whom each names, so a caller's own are looked up. */
function read<G extends DecidingGrant>(grants: readonly G[], indexed: boolean): Read<G> {
  const everyone: G[] = []
  const users: G[] = []
  const apps: G[] = []
  const projects: G[] = []
  const listed = new Map<string, G[]>()
  // A grant that names two of a kind is listed once: while its principals are gone through, it's the last of each list it's in.
  const add = (list: G[], grant: G) => {
    if (list.at(-1) !== grant) list.push(grant)
  }
  for (const grant of grants)
    for (const principal of grant.principals) {
      if (principal.kind === 'everyone') add(everyone, grant)
      else if (principal.kind === 'all-users') add(users, grant)
      else if (principal.kind === 'all-apps') add(apps, grant)
      else if (principal.kind === 'all-projects') add(projects, grant)
      else if (indexed) {
        const name = listedBy(principal)
        let list = listed.get(name)
        if (!list) listed.set(name, (list = []))
        add(list, grant)
      }
    }
  const matched = (named: readonly G[], level: Level): Matched<GrantSource<G>>[] => named.map((grant) => ({ level, can: grant.can, source: { grant } }))
  let open: Layers | undefined
  const forEveryone = () => (open ??= over(matched(everyone, 'everyone')))
  const groups = new Map<string, Group>()
  const group = (name: string, named: () => readonly G[]): Group => {
    let found = groups.get(name)
    if (!found) {
      const naming = matched(named(), 'group')
      if (groups.size >= GROUPS_MAX) groups.clear()
      groups.set(name, (found = { grants: naming.length, alone: over(naming), all: over(naming, forEveryone()) }))
    }
    return found
  }
  return {
    naming: indexed ? (caller) => new Set(lookedUpBy(caller).flatMap((name) => listed.get(name) ?? [])) : () => grants,
    everyone: forEveryone,
    group({ caller, member, teamProject, teamApp }) {
      if (caller.kind === 'user' && member === true) return group('users', () => users)
      if (caller.kind === 'app' && teamApp === true) return group('apps', () => apps)
      if (caller.kind === 'project' && teamProject === true) {
        const { environment } = caller
        return group(`projects in ${environment}`, () => projects.filter((grant) => grant.principals.some((principal) => principal.kind === 'all-projects' && principal.environments.includes(environment))))
      }
      return null
    },
  }
}

/** The lists `indexGrants` read, each with what it read of it. */
const INDEXED = new WeakMap<readonly DecidingGrant[], Read<DecidingGrant>>()

/**
 * `grants` as a list whose decisions share what they can: what its grants give everyone and each
 * group is worked out once and kept with the list, and the grants that name a caller are looked
 * up, so a `grantAccess` on it costs what the caller's own grants cost, however many the board
 * has. It decides the same as the list it was made from.
 *
 * The list is frozen, the same one when it was already, and its grants aren't to change: once the
 * board's grants do, index the new list.
 */
export function indexGrants<G extends DecidingGrant>(grants: readonly G[]): readonly G[] {
  if (INDEXED.has(grants)) return grants
  const list = Object.isFrozen(grants) ? grants : Object.freeze([...grants])
  INDEXED.set(list, read(list, true))
  return list
}

const readOf = <G extends DecidingGrant>(grants: readonly G[]) => (INDEXED.get(grants) as Read<G> | undefined) ?? read(grants, false)

/** The grants that name the caller itself, as one of their principals: the closest a grant can be. */
function own<G extends DecidingGrant>(board: Read<G>, facts: GrantFacts<G>, made?: MadeOutTo): Matched<GrantSource<G>>[] {
  const matched: Matched<GrantSource<G>>[] = []
  for (const grant of board.naming(facts.caller)) if (closeness(grant, facts, false, made) === 'principal') matched.push({ level: 'principal', can: grant.can, source: { grant } })
  return matched
}

/**
 * What the caller may do by the board's grants: `caller`, all of it, as `GET /me` says, and `own`,
 * the same without `everyone`'s grants, what `checkGrantChange` judges reach by. At each channel the
 * most specific pattern a grant naming it gives decides, then the closest principal there, and
 * grants tied there add up; `cap` caps both, and a token's `can` narrows them. Null when
 * nothing but `everyone` names it, since `everyone` lets no one in itself.
 */
export function grantAccess<G extends DecidingGrant>(facts: GrantFacts<G>): { caller: Access; own: Access } | null {
  const board = readOf(facts.grants)
  if ((facts.caller.kind === 'github' || facts.caller.kind === 'oidc') && facts.caller.every) {
    // Every token of an actor at once: what each kind of its tokens may do, added up. A kind
    // nothing but `everyone` names is let in by nothing.
    const admitted = kinds(board, facts).filter((matched) => matched.length > 0)
    if (admitted.length === 0) return null
    return { caller: limited(union(admitted.map((matched) => stacked(over(matched, board.everyone())))), facts), own: limited(union(admitted.map((matched) => stacked(over(matched)))), facts) }
  }
  const matched = own(board, facts)
  const group = board.group(facts)
  // What `admits` says, of the grants that name the caller itself and the ones that name its group.
  if (!(facts.caller.kind === 'user' && facts.member === true) && matched.length === 0 && (group?.grants ?? 0) === 0) return null
  return { caller: limited(stacked(over(matched, group?.all ?? board.everyone())), facts), own: limited(stacked(over(matched, group?.alone ?? NO_LAYERS)), facts) }
}

/** A caller as every token of its actor is: with nothing a grant can ask of one token, no ref, workflow, or event, and no claim but `sub`. Only a grant that asks no more than the actor matches it. */
function bare(caller: Caller): Caller {
  if (caller.kind === 'github') return { kind: 'github', repository: caller.repository, ...(caller.repositoryId !== undefined ? { repositoryId: caller.repositoryId } : {}) }
  if (caller.kind === 'oidc') return { kind: 'oidc', issuer: caller.issuer, claims: Object.hasOwn(caller.claims, 'sub') ? { sub: caller.claims.sub } : {} }
  return caller
}

/**
 * The grants that name an `every` caller's actor itself, for each kind of its tokens: the grants
 * that ask no more of a token than its actor, which every token matches, and, for each grant that
 * asks more, those with it. A token matches the first and any of the rest, and what it may do is
 * within what these give with `everyone`'s grants, added up: the pattern that decides a channel
 * for it, and the grants that win there, decide it in one of them. So a grant that takes a channel
 * from one branch's runs takes it from no other's. Where a token of one such grant always matches
 * another that takes away what the first gives, these give more than any token gets.
 *
 * An issuer's tokens are made out to the board, or to an audience a grant names for them, and one
 * made out to an audience matches the grants that name it alone. So each of those is worked out
 * apart: a grant for the board's tokens takes nothing from the ones made out to an audience.
 */
function kinds<G extends DecidingGrant>(board: Read<G>, facts: GrantFacts<G>): Matched<GrantSource<G>>[][] {
  const { caller } = facts
  const named: string[] = []
  for (const grant of board.naming(caller))
    for (const principal of grant.principals) if (principal.kind === 'oidc' && principal.audience !== undefined && levelOf(principal, facts, [principal.audience]) !== null) named.push(principal.audience)
  return [null, ...new Set(named)].flatMap((audience) => {
    const made = audience === null ? null : [audience]
    const always = own(board, { ...facts, caller: bare(caller) }, made)
    const asked = new Set(always.map((found) => found.source.grant))
    const more = own(board, facts, made).filter((found) => !asked.has(found.source.grant))
    return [always, ...more.map((found) => [...always, found])]
  })
}

/**
 * Which grants decide `channel` for the caller: the `pattern` that wins there, the patterns it wins
 * `over`, most specific first, the `level` that wins at it, the `grants` at that level, which add
 * up, and what the caller may do there, `permissions`, after its `cap` and its token's `can`.
 * `capped` says whether the cap took anything away. `pattern` and `level` are null for a caller
 * nothing lets in, whose `permissions` are empty. What `grantAccess` gives, explained.
 */
export type GrantExplanation<G extends DecidingGrant = DecidingGrant> = {
  pattern: string | null
  over: string[]
  level: Level | null
  grants: G[]
  capped: boolean
  permissions: Permission[]
}

/** Which grants decide `channel` for the caller `facts` describes, from plain data, as a board explains it. */
export function explainGrants<G extends DecidingGrant>(facts: GrantFacts<G>, channel: string): GrantExplanation<G> {
  const matched = matchedFor(facts)
  if (!admits(facts, matched)) return { pattern: null, over: [], level: null, grants: [], capped: false, permissions: [] }
  const decision = decide(matched, channel)
  const cap = facts.cap === undefined ? null : compileAccess({ '*': [...facts.cap] })
  const capped = cap ? decision.permissions.filter((permission) => cap.can(permission, channel)) : [...decision.permissions]
  const token = facts.can === undefined ? null : compileAccess(facts.can)
  return {
    pattern: decision.pattern,
    over: [...decision.over],
    level: decision.level,
    grants: decision.sources.map((source) => source.grant),
    capped: capped.length < decision.permissions.length,
    permissions: token ? capped.filter((permission) => token.can(permission, channel)) : capped,
  }
}
