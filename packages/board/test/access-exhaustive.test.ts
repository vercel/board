import { describe, expect, it } from 'vitest'
import { ChannelPath } from '../src/contract/schemas.ts'
import {
  authorize,
  combine,
  compileAccess,
  expand,
  IMPLIES,
  parsePattern,
  parseCan,
  PERMISSIONS,
  union,
  type Access,
  type Permission,
} from '../src/server/access.ts'
import type { GrantPrincipal } from '../src/server/auth.ts'
import { grantAccess, indexGrants, type DecidingGrant, type GrantFacts } from '../src/server/grants.ts'

// The real evaluator against an independent reference implementation, over
// every case of a small universe of channels, patterns, and grants. The
// reference below is written from the rules as the docs state them, never from
// the evaluator, so the evaluator is never asked to check itself.

const CHANNELS = ['a', 'a/b', 'c'] as const
const PATTERNS = ['*', 'a', 'a/', 'a/b', 'a/b/', 'c', 'c/'] as const
/**
 * Channels that exist, plus channels the patterns govern that don't exist
 * yet (`a/x`, a new top-level `z`) and one that only shares a prefix (`ab`,
 * which `a/` must not cover). Together they decide `everywhere` and
 * `anywhere`: every pattern governs at least one of them alone.
 */
const PROBES = [...CHANNELS, 'a/x', 'a/b/x', 'c/x', 'ab', 'z'] as const

type Perms = ReadonlySet<Permission>
type ChannelMap = Readonly<Record<string, readonly Permission[]>>

// What each permission brings with it, and a set with everything its members bring.
const EXPECTED_IMPLICATIONS: Record<Permission, readonly Permission[]> = {
  read: [],
  post: [],
  react: ['read'],
  label: ['read'],
  sync: ['read'],
  manage: PERMISSIONS.filter((permission) => permission !== 'manage'),
}
const withImplied = (set: Iterable<Permission>): Perms => {
  const out = new Set(set)
  for (const permission of [...out]) for (const implied of EXPECTED_IMPLICATIONS[permission]) out.add(implied)
  return out
}

// The most specific pattern covering a channel decides.
const isSubtree = (pattern: string) => pattern !== '*' && pattern.endsWith('/')
const covers = (pattern: string, channel: string) =>
  pattern === '*' ||
  pattern === channel ||
  (isSubtree(pattern) &&
    (pattern.slice(0, -1) === channel || (channel.length > pattern.length && channel.startsWith(pattern))))
const specificity = (pattern: string) =>
  pattern === '*' ? 0 : isSubtree(pattern) ? 2 * pattern.length - 3 : 2 * pattern.length
const grantFor = (map: ChannelMap, channel: string): readonly Permission[] => {
  const covering = Object.keys(map).filter((pattern) => covers(pattern, channel))
  if (covering.length === 0) return []
  return map[covering.reduce((best, pattern) => (specificity(pattern) > specificity(best) ? pattern : best))]!
}

// What a caller holds in a channel: its grant with what that implies, intersected with any scope.
const held = (map: ChannelMap, channel: string, scope?: ChannelMap): Perms => {
  const grant = withImplied(grantFor(map, channel))
  if (!scope) return grant
  const narrowing = withImplied(grantFor(scope, channel))
  return new Set([...grant].filter((permission) => narrowing.has(permission)))
}

/** What using each permission takes: a verb that addresses a message by ID also needs read. */
const USE_NEEDS: Record<Permission, readonly Permission[]> = {
  read: ['read'],
  post: ['post'],
  react: ['react', 'read'],
  label: ['label', 'read'],
  sync: ['sync', 'read'],
  // Cancelling someone's schedule, which must be readable first.
  manage: ['manage', 'read'],
}

/** Every subset of `items`. */
const subsets = <T>(items: readonly T[]): T[][] =>
  items.reduce<T[][]>((all, item) => [...all, ...all.map((subset) => [...subset, item])], [[]])

/** Every map that gives each of `patterns` one of `grants`, or leaves it out. */
const maps = (patterns: readonly string[], grants: readonly (readonly Permission[])[]): ChannelMap[] =>
  patterns.reduce<ChannelMap[]>(
    (all, pattern) => all.flatMap((map) => [map, ...grants.map((grant) => ({ ...map, [pattern]: grant }))]),
    [{}],
  )

const hidden = () => new Error('hidden')

/**
 * The evaluator's answer for every permission in every probe is the reference's,
 * every permission it gives can be used (`authorize` lets it through, the
 * 404-unless-readable guard included), and what it says about every channel,
 * including ones that don't exist yet, is what the probes say.
 */
function agrees(access: Access, expected: (channel: string) => Perms, label: string) {
  const expectations = new Map(PROBES.map((channel) => [channel, expected(channel)]))
  for (const [channel, permissions] of expectations) {
    for (const permission of PERMISSIONS) {
      const can = access.can(permission, channel)
      if (can !== permissions.has(permission))
        expect.fail(`${label}: ${permission} in ${channel} is ${can}, the reference says ${!can}`)
      if (!can) continue
      for (const needed of USE_NEEDS[permission])
        if (!access.can(needed, channel)) expect.fail(`${label}: ${permission} in ${channel} without ${needed} can never be used`)
      // Starting a thread addresses nothing, so only post goes without the guard.
      const proof = authorize(access, permission, channel, permission === 'post' ? undefined : hidden)
      if (proof.channel !== channel) expect.fail(`${label}: a proof for another channel`)
    }
    if (access.readable(channel) !== permissions.has('read')) expect.fail(`${label}: readable(${channel}) disagrees with can`)
  }
  for (const permission of PERMISSIONS) {
    const everywhere = [...expectations.values()].every((permissions) => permissions.has(permission))
    const anywhere = [...expectations.values()].some((permissions) => permissions.has(permission))
    if (access.everywhere(permission) !== everywhere) expect.fail(`${label}: everywhere(${permission}) is ${!everywhere}`)
    if (access.anywhere(permission) !== anywhere) expect.fail(`${label}: anywhere(${permission}) is ${!anywhere}`)
  }
  if (access.readsAll !== access.everywhere('read')) expect.fail(`${label}: readsAll disagrees with everywhere(read)`)
}

const show = (map: ChannelMap) => JSON.stringify(map)

describe('access, exhaustively over a small universe', () => {
  it('keeps the implications table, closed', () => {
    expect(Object.fromEntries(PERMISSIONS.map((permission) => [permission, [...IMPLIES[permission]].sort()]))).toEqual(
      Object.fromEntries(PERMISSIONS.map((permission) => [permission, [...EXPECTED_IMPLICATIONS[permission]].sort()])),
    )
    for (const grant of subsets(PERMISSIONS)) {
      const expanded = expand(grant)
      // Holding a permission is holding everything it implies, and nothing more.
      expect(expanded, grant.join(',')).toEqual(withImplied(grant))
      // One hop is enough: the table is closed.
      expect(withImplied(expanded)).toEqual(expanded)
      if (grant.includes('manage')) expect(expanded).toEqual(new Set(PERMISSIONS))
    }
    expect(expand('all')).toEqual(new Set(PERMISSIONS))
  })

  it('resolves every grant on every pattern, and the list shorthand', () => {
    for (const grant of subsets(PERMISSIONS)) {
      for (const pattern of PATTERNS) {
        const map = { [pattern]: grant }
        agrees(compileAccess(map), (channel) => held(map, channel), show(map))
      }
      agrees(compileAccess(grant), (channel) => held({ '*': grant }, channel), `list ${grant.join(',')}`)
    }
    agrees(compileAccess('all'), () => new Set(PERMISSIONS), 'all')
  })

  it('lets the most specific pattern decide, for every map of the patterns', () => {
    // Three answers on seven patterns, each also left out: 4^7 maps. Any two
    // patterns that could be confused get different answers in one of them.
    const grants: Permission[][] = [[], ['read'], ['react', 'post']]
    for (const map of maps(PATTERNS, grants)) {
      const access = compileAccess(map)
      agrees(access, (channel) => held(map, channel), show(map))
      // The summary `vb whoami` prints says the same thing.
      agrees(compileAccess(access.summary()), (channel) => held(map, channel), `summary of ${show(map)}`)
    }
  })

  it('only narrows: a scope is the intersection, channel by channel, for every pair of maps', () => {
    // Up to two patterns a side, so a scope's patterns meet the grant's
    // in every arrangement: 1 + 7·3 + 21·9 = 211 maps a side.
    const grants: Permission[][] = [[], ['read'], ['react', 'post']]
    const small = maps(PATTERNS, grants).filter((map) => Object.keys(map).length <= 2)
    const compiled = small.map((map) => compileAccess(map))
    for (const [i, map] of small.entries())
      for (const [j, scope] of small.entries()) {
        const label = `${show(map)} scoped to ${show(scope)}`
        const narrowed = compiled[i]!.narrow(compiled[j]!)
        agrees(narrowed, (channel) => held(map, channel, scope), label)
        for (const channel of PROBES)
          for (const permission of PERMISSIONS)
            if (narrowed.can(permission, channel) && !compiled[i]!.can(permission, channel)) expect.fail(`${label} widens`)
      }
  })

  it('narrows the same from the header as from config, as Pi’s proxy sends it', () => {
    const grants: Permission[][] = [[], ['read'], ['react', 'post']]
    const owner = { '*': ['manage'] } as const satisfies ChannelMap
    const intake = { 'a/': ['post'], 'a/b': [], c: ['react'] } as const satisfies ChannelMap
    for (const scope of maps(PATTERNS, grants).filter((map) => Object.keys(map).length > 0 && Object.keys(map).length <= 3)) {
      const header = Object.entries(scope)
        .map(([pattern, grant]) => `${pattern}=${grant.join(',')}`)
        .join(';')
      expect(parseCan(header), header).toEqual(scope)
      for (const map of [owner, intake])
        agrees(compileAccess(map).narrow(parseCan(header)), (channel) => held(map, channel, scope), `${show(map)} with ${header}`)
    }
    // Pi's sandbox: full access behind its proxy's scope.
    const pi = { 'a/': ['read', 'post', 'react', 'label'], 'a/b': ['read', 'sync'] } as const satisfies ChannelMap
    agrees(compileAccess(owner).narrow(parseCan('a/=read,post,react,label;a/b=read,sync')), (channel) => held(owner, channel, pi), 'pi')
  })

  it('reads only *, a channel, or a channel and its subtree, and says what to type for any other *', () => {
    // Every string up to five characters over a, b, /, *, and -.
    const alphabet = ['a', 'b', '/', '*', '-']
    let strings = ['']
    for (let length = 1, last = ['']; length <= 5; length++)
      strings = [...strings, ...(last = last.flatMap((prefix) => alphabet.map((char) => prefix + char)))]
    const channel = (path: string) => ChannelPath.safeParse(path).success
    for (const pattern of strings) {
      const valid = pattern === '*' || channel(pattern) || (pattern.endsWith('/') && channel(pattern.slice(0, -1)))
      const parsed = (() => {
        try {
          parsePattern(pattern)
          return null
        } catch (error) {
          return (error as Error).message
        }
      })()
      if (valid) {
        if (parsed !== null) expect.fail(`${pattern} is a pattern, but: ${parsed}`)
        expect(() => compileAccess({ [pattern]: ['read'] })).not.toThrow()
        expect(() => parseCan(`${pattern}=read`)).not.toThrow()
        continue
      }
      if (parsed === null) expect.fail(`${pattern || '(empty)'} isn't a pattern, but parsed`)
      if (!parsed.startsWith(`invalid channel pattern ${pattern || '(empty)'}: write `)) expect.fail(`${pattern}: ${parsed}`)
      // A glob says what it should have been: `*`, or the subtree of what comes before it.
      const before = pattern.split('*')[0]!.replace(/\/+$/, '')
      if (pattern.includes('*') && (before === '' || channel(before))) {
        const hint = before === '' ? 'write * for every channel' : `write ${before}/ for ${before} and its subtree`
        if (!parsed.endsWith(hint)) expect.fail(`${pattern}: ${parsed}, not ${hint}`)
      }
      expect(() => compileAccess({ [pattern]: ['read'] }), pattern).toThrow('invalid channel pattern')
      expect(() => parseCan(`${pattern}=read`), pattern).toThrow('invalid channel pattern')
    }
  })
})

// The same reference, at random over a deeper universe: patterns nested four levels down, a channel
// and its subtree named apart, and names that start like another (`a`, `ab`), which no subtree may
// take for its own. Each case comes from its seed, so one that fails fails again.

const NAMES = ['a', 'ab', 'b'] as const
/** A name no pattern uses: a channel under it, or named it, is one nothing names. */
const UNNAMED = 'zz'
/** How close a grant's principal is to a caller, closest first. */
const CLOSEST_FIRST = ['principal', 'group', 'everyone'] as const
type MatchedMap = { level: (typeof CLOSEST_FIRST)[number]; can: ChannelMap }

/** Numbers in [0, 1) that follow from `seed`: mulberry32. */
const seeded = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
  return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32
}

/** What a case is made of, from its seed. */
const drawing = (seed: number) => {
  const random = seeded(seed)
  const below = (count: number) => Math.floor(random() * count)
  const path = () => Array.from({ length: 1 + below(4) }, () => NAMES[below(NAMES.length)]!).join('/')
  /** An empty list one time in five, which closes what it names. */
  const grant = (): Permission[] => (below(5) === 0 ? [] : PERMISSIONS.filter(() => below(3) === 0))
  /** `*` one time in three, and up to `most` paths, each as a channel, as its subtree, or as both. */
  const map = (most = 6): ChannelMap => {
    const out: Record<string, Permission[]> = {}
    if (below(3) === 0) out['*'] = grant()
    for (let left = below(most + 1); left > 0; left--) {
      const named = path()
      const as = below(3)
      if (as !== 0) out[named] = grant()
      if (as !== 1) out[`${named}/`] = grant()
    }
    return out
  }
  const matched = (): MatchedMap[] => Array.from({ length: 1 + below(5) }, () => ({ level: CLOSEST_FIRST[below(3)]!, can: map(3) }))
  return { grant, map, matched }
}

/** The path each pattern of `maps` names. */
const pathsIn = (maps: readonly ChannelMap[]) => [
  ...new Set(maps.flatMap((map) => Object.keys(map).filter((pattern) => pattern !== '*').map((pattern) => (isSubtree(pattern) ? pattern.slice(0, -1) : pattern)))),
]

/**
 * Channels that decide an access whose patterns name `paths`: each path and every channel above
 * it, a channel under each that nothing names, one beside each whose name only starts like it, and
 * a top-level channel nothing names. Every pattern governs one of them alone.
 */
const probesOf = (paths: readonly string[]) => {
  const out = new Set<string>([UNNAMED])
  for (const path of paths) {
    const parts = path.split('/')
    for (let depth = 1; depth <= parts.length; depth++) {
      const above = parts.slice(0, depth).join('/')
      out.add(above).add(`${above}/${UNNAMED}`).add(`${above}b`).add(`${above}b/${UNNAMED}`)
    }
    out.add(`${path}/a`).add(`${path}/${UNNAMED}/${UNNAMED}`)
  }
  return [...out]
}

const listed = (permissions: Perms) => PERMISSIONS.filter((permission) => permissions.has(permission))
const sameSet = (a: Perms, b: Perms) => a.size === b.size && [...a].every((permission) => b.has(permission))

/**
 * The one summary of an access that answers `answer`: `*` unless it gives nothing, a subtree that
 * gives something other than the subtree it's in (than `*`, at the top), and a channel that gives
 * something other than its own subtree; `*` first and the rest sorted. What a pattern gives is
 * what a channel only it governs gets.
 */
const summaryOf = (answer: (channel: string) => Perms, paths: readonly string[]) => {
  const top = answer(UNNAMED)
  const out: [string, Permission[]][] = top.size > 0 ? [['*', listed(top)]] : []
  for (const path of paths) {
    const subtree = answer(`${path}/${UNNAMED}`)
    const around = path.includes('/') ? answer(`${path.slice(0, path.lastIndexOf('/'))}/${UNNAMED}`) : top
    if (!sameSet(subtree, around)) out.push([`${path}/`, listed(subtree)])
    if (!sameSet(answer(path), subtree)) out.push([path, listed(answer(path))])
  }
  return out.sort(([a], [b]) => (a === '*' ? -1 : b === '*' ? 1 : a.localeCompare(b)))
}

/**
 * The evaluator answers as the reference does: in every probe, about every channel at once, where
 * each pattern itself decides, and in its summary.
 */
function answers(access: Access, answer: (channel: string) => Perms, paths: readonly string[], label: string) {
  const expectations = new Map(probesOf(paths).map((channel) => [channel, answer(channel)]))
  for (const [channel, permissions] of expectations) {
    for (const permission of PERMISSIONS)
      if (access.can(permission, channel) !== permissions.has(permission))
        expect.fail(`${label}: ${permission} in ${channel} is ${!permissions.has(permission)}, the reference says ${permissions.has(permission)}`)
    if (access.readable(channel) !== permissions.has('read')) expect.fail(`${label}: readable(${channel}) is ${!permissions.has('read')}`)
  }
  for (const permission of PERMISSIONS) {
    const everywhere = [...expectations.values()].every((permissions) => permissions.has(permission))
    const anywhere = [...expectations.values()].some((permissions) => permissions.has(permission))
    if (access.everywhere(permission) !== everywhere) expect.fail(`${label}: everywhere(${permission}) is ${!everywhere}`)
    if (access.anywhere(permission) !== anywhere) expect.fail(`${label}: anywhere(${permission}) is ${!anywhere}`)
  }
  if (access.readsAll !== [...expectations.values()].every((permissions) => permissions.has('read'))) expect.fail(`${label}: readsAll is ${access.readsAll}`)
  // Where a pattern itself decides: `*` in a top-level channel nothing names, a subtree in a channel under it nothing names, a channel in itself.
  const deciding: [string, string][] = [['*', UNNAMED], ...paths.flatMap((path): [string, string][] => [[path, path], [`${path}/`, `${path}/${UNNAMED}`]])]
  for (const [pattern, channel] of deciding)
    for (const permission of PERMISSIONS)
      if (access.at(permission, pattern) !== answer(channel).has(permission)) expect.fail(`${label}: ${permission} at ${pattern} is ${access.at(permission, pattern)}`)
  expect(Object.entries(access.summary()), `${label}: summary`).toEqual(summaryOf(answer, paths))
}

/** What grants that match one caller give together, as one map: at each pattern, the lists of the closest level that names it, added up. */
const closestOf = (matched: readonly MatchedMap[]): ChannelMap => {
  const out: Record<string, Permission[]> = {}
  for (const pattern of new Set(matched.flatMap(({ can }) => Object.keys(can)))) {
    const naming = matched.filter(({ can }) => Object.hasOwn(can, pattern))
    const closest = CLOSEST_FIRST.find((level) => naming.some((grant) => grant.level === level))
    out[pattern] = naming.filter((grant) => grant.level === closest).flatMap((grant) => [...grant.can[pattern]!])
  }
  return out
}

const SEEDS = Array.from({ length: 400 }, (_, index) => index + 1)

describe('access, at random over nested patterns', () => {
  it('lets the most specific pattern decide, and says so at each pattern and in its summary', () => {
    for (const seed of SEEDS) {
      const map = drawing(seed).map(10)
      answers(compileAccess(map), (channel) => held(map, channel), pathsIn([map]), `seed ${seed}: ${show(map)}`)
    }
  })

  it('narrows to the intersection, by a can and by an access', () => {
    for (const seed of SEEDS) {
      const draw = drawing(seed)
      const [map, scope] = [draw.map(), draw.map()]
      const label = `seed ${seed}: ${show(map)} scoped to ${show(scope)}`
      for (const narrowed of [compileAccess(map).narrow(scope), compileAccess(map).narrow(compileAccess(scope))])
        answers(narrowed, (channel) => held(map, channel, scope), pathsIn([map, scope]), label)
    }
  })

  it('adds accesses up, channel by channel', () => {
    for (const seed of SEEDS) {
      const draw = drawing(seed)
      const sides = [draw.map(4), draw.map(4), draw.map(4)]
      const added = union(sides.map((side) => compileAccess(side)))
      answers(added, (channel) => new Set(sides.flatMap((side) => [...held(side, channel)])), pathsIn(sides), `seed ${seed}: ${sides.map(show).join(' and ')}`)
    }
  })

  it('combines the grants that match a caller, the closest deciding at each pattern, then caps and narrows what they give', () => {
    for (const seed of SEEDS) {
      const draw = drawing(seed)
      const matched = draw.matched()
      const [cap, token] = [{ '*': draw.grant() }, draw.map(3)]
      const together = closestOf(matched)
      const label = `seed ${seed}: ${JSON.stringify(matched)}`
      const combined = combine(matched.map((grant) => ({ ...grant, source: null })))
      answers(combined, (channel) => held(together, channel), pathsIn([together]), label)
      // As a grant decision does: capped, then narrowed by a token.
      const limited = (channel: string) => new Set([...held(together, channel, cap)].filter((permission) => held(token, channel).has(permission)))
      answers(combined.narrow(cap).narrow(compileAccess(token)), limited, pathsIn([together, token]), `${label} capped to ${show(cap)} and narrowed to ${show(token)}`)
    }
  })
})

// The same reference for a board's grants: whom a grant names and how closely, and what the grants
// that name a caller give it together. Each caller is decided on the list of grants itself and on
// a list `indexGrants` read, one for all the callers of a case, so whatever a decision keeps for
// the next one is in it.

/** A caller, with what its board knows of it. */
type Who =
  | { kind: 'user'; userId: string; member: boolean }
  | { kind: 'project'; projectId: string; environment: string; teamId: string; teamProject: boolean }
  | { kind: 'app'; clientId: string; teamApp: boolean }
  | { kind: 'github'; repository: string; repositoryId: string; ref: string }
  | { kind: 'oidc'; issuer: string; sub: string }

const USERS = ['u_1', 'u_2', 'u_3'] as const
const PROJECTS = ['prj_1', 'prj_2'] as const
const ENVIRONMENTS = ['production', 'preview', 'development'] as const
const TEAMS = ['team_1', 'team_2'] as const
const APPS = ['cl_1', 'cl_2'] as const
const REPOSITORIES = [{ repository: 'acme/web', repositoryId: '1' }, { repository: 'acme/api', repositoryId: '2' }] as const
const BRANCHES = ['main', 'next'] as const
const ISSUERS = ['https://one.example', 'https://two.example'] as const
const SUBS = ['job:build', 'job:deploy'] as const

/** Every caller of the universe: on the team and off it, in each environment, on each branch. */
const CALLERS: Who[] = [
  ...USERS.flatMap((userId) => [true, false].map((member): Who => ({ kind: 'user', userId, member }))),
  ...PROJECTS.flatMap((projectId) => ENVIRONMENTS.flatMap((environment) => TEAMS.map((teamId): Who => ({ kind: 'project', projectId, environment, teamId, teamProject: teamId === 'team_1' })))),
  ...APPS.flatMap((clientId) => [true, false].map((teamApp): Who => ({ kind: 'app', clientId, teamApp }))),
  ...REPOSITORIES.flatMap((named) => BRANCHES.map((branch): Who => ({ kind: 'github', ...named, ref: `refs/heads/${branch}` }))),
  ...ISSUERS.flatMap((issuer) => SUBS.map((sub): Who => ({ kind: 'oidc', issuer, sub }))),
]

/** The caller as a decision takes it. */
const factsOf = (who: Who): Omit<GrantFacts, 'grants'> => {
  switch (who.kind) {
    case 'user':
      return { caller: { kind: 'user', userId: who.userId }, member: who.member }
    case 'project':
      return { caller: { kind: 'project', projectId: who.projectId, environment: who.environment, teamId: who.teamId }, teamProject: who.teamProject }
    case 'app':
      return { caller: { kind: 'app', clientId: who.clientId }, teamApp: who.teamApp }
    case 'github':
      return { caller: { kind: 'github', repository: who.repository, repositoryId: who.repositoryId, ref: who.ref } }
    case 'oidc':
      return { caller: { kind: 'oidc', issuer: who.issuer, claims: { sub: who.sub } } }
  }
}

/**
 * How close a principal is to a caller, or null when it doesn't name it: the caller itself, a
 * group it's in, or everyone. A repository is named by its ID where the grant has one, and by its
 * name otherwise; a project in the environments the grant names, and of the team it names if any.
 */
const closenessOf = (principal: GrantPrincipal, who: Who): MatchedMap['level'] | null => {
  switch (principal.kind) {
    case 'everyone':
      return 'everyone'
    case 'all-users':
      return who.kind === 'user' && who.member ? 'group' : null
    case 'all-apps':
      return who.kind === 'app' && who.teamApp ? 'group' : null
    case 'all-projects':
      return who.kind === 'project' && who.teamProject && principal.environments.includes(who.environment) ? 'group' : null
    case 'user':
      return who.kind === 'user' && who.userId === principal.userId ? 'principal' : null
    case 'app':
      return who.kind === 'app' && who.clientId === principal.clientId ? 'principal' : null
    case 'project':
      return who.kind === 'project' && who.projectId === principal.projectId && (principal.teamId === undefined || principal.teamId === who.teamId) && principal.environments.includes(who.environment) ? 'principal' : null
    case 'github': {
      if (who.kind !== 'github') return null
      const same = principal.repositoryId !== undefined ? principal.repositoryId === who.repositoryId : principal.repository === who.repository
      return same && (principal.branch === undefined || who.ref === `refs/heads/${principal.branch}`) ? 'principal' : null
    }
    case 'oidc':
      return who.kind === 'oidc' && principal.issuer === who.issuer && principal.claims.sub === who.sub ? 'principal' : null
  }
}

/** The grants that name a caller, each as close as its closest principal; without what names everyone, when `own`. */
const matchedOf = (grants: readonly (DecidingGrant & { can: ChannelMap })[], who: Who, own = false): MatchedMap[] =>
  grants.flatMap((grant) => {
    const levels = grant.principals.filter((principal) => !(own && principal.kind === 'everyone')).map((principal) => closenessOf(principal, who))
    const closest = CLOSEST_FIRST.find((level) => levels.includes(level))
    return closest ? [{ level: closest, can: grant.can }] : []
  })

/** A board's grants, from a seed: up to ten, each naming up to three principals of any kind. */
const grantsOf = (seed: number) => {
  const random = seeded(seed * 7919)
  const below = (count: number) => Math.floor(random() * count)
  const pick = <T>(items: readonly T[]) => items[below(items.length)]!
  const environments = () => {
    const some = ENVIRONMENTS.filter(() => below(2) === 0)
    return some.length > 0 ? some : [pick(ENVIRONMENTS)]
  }
  const principal = (): GrantPrincipal => {
    switch (below(11)) {
      case 0:
      case 1:
        return { kind: 'everyone' }
      case 2:
        return { kind: 'all-users' }
      case 3:
        return { kind: 'all-apps' }
      case 4:
        return { kind: 'all-projects', environments: environments() }
      case 5:
      case 6:
        return { kind: 'user', userId: pick(USERS) }
      case 7:
        return { kind: 'app', clientId: pick(APPS) }
      case 8:
        return { kind: 'project', projectId: pick(PROJECTS), environments: environments(), ...(below(2) === 0 ? { teamId: pick(TEAMS) } : {}) }
      case 9:
        // A name and an ID that may be another repository's: the ID decides where there is one.
        return { kind: 'github', repository: pick(REPOSITORIES).repository, ...(below(2) === 0 ? { repositoryId: pick(REPOSITORIES).repositoryId } : {}), ...(below(3) === 0 ? { branch: pick(BRANCHES) } : {}) }
      default:
        return { kind: 'oidc', issuer: pick(ISSUERS), claims: { sub: pick(SUBS) } }
    }
  }
  const draw = drawing(seed)
  return Array.from({ length: 1 + below(10) }, () => ({ principals: Array.from({ length: 1 + below(3) }, principal), can: draw.map(3) }))
}

describe('grants, at random over every kind of principal and caller', () => {
  it('lets in whom a grant or the team does, and gives each what the closest grants at the most specific pattern give, capped and narrowed, on the list itself and on an indexed one', () => {
    for (const seed of SEEDS.slice(0, 250)) {
      const grants = grantsOf(seed)
      const indexed = indexGrants(grants)
      const draw = drawing(seed + 1000)
      for (const [index, who] of CALLERS.entries()) {
        const label = `seed ${seed}: ${JSON.stringify(who)} on ${JSON.stringify(grants)}`
        const matched = matchedOf(grants, who)
        const admitted = (who.kind === 'user' && who.member) || matched.some(({ level }) => level !== 'everyone')
        // One caller in three is capped and narrowed by its token, as a request's is.
        const limits = (seed + index) % 3 === 0 ? { cap: draw.grant(), can: draw.map(3) } : undefined
        const reference = (given: readonly MatchedMap[]) => {
          const together = closestOf(given)
          const answer = (channel: string): Perms =>
            limits ? new Set([...held(together, channel, { '*': limits.cap })].filter((permission) => held(limits.can, channel).has(permission))) : held(together, channel)
          return { answer, paths: pathsIn(limits ? [together, limits.can] : [together]) }
        }
        for (const [list, from] of [['the list', grants], ['an indexed list', indexed]] as const) {
          const decided = grantAccess({ ...factsOf(who), grants: from, ...limits })
          if (!admitted) {
            if (decided !== null) expect.fail(`${label}: let in on ${list}`)
            continue
          }
          if (decided === null) expect.fail(`${label}: not let in on ${list}`)
          const [all, own] = [reference(matched), reference(matchedOf(grants, who, true))]
          answers(decided.caller, all.answer, all.paths, `${label}: on ${list}`)
          answers(decided.own, own.answer, own.paths, `${label}: by its own grants, on ${list}`)
        }
      }
    }
  })

  it("gives every token of an actor at once the same on an indexed list as on the list itself", () => {
    for (const seed of SEEDS.slice(0, 250)) {
      const grants = grantsOf(seed)
      const indexed = indexGrants(grants)
      const paths = pathsIn(grants.map(({ can }) => can))
      for (const who of CALLERS) {
        if (who.kind !== 'github' && who.kind !== 'oidc') continue
        const facts = factsOf(who)
        const every = { ...facts, caller: { ...facts.caller, every: true } } as Omit<GrantFacts, 'grants'>
        const [plain, shared] = [grantAccess({ ...every, grants }), grantAccess({ ...every, grants: indexed })]
        const label = `seed ${seed}: every token of ${JSON.stringify(who)} on ${JSON.stringify(grants)}`
        if (plain === null || shared === null) {
          if (plain !== shared) expect.fail(`${label}: let in on one and not on the other`)
          continue
        }
        for (const side of ['caller', 'own'] as const)
          answers(shared[side], (channel) => new Set(PERMISSIONS.filter((permission) => plain[side].can(permission, channel))), paths, `${label}: ${side}`)
      }
    }
  })
})
