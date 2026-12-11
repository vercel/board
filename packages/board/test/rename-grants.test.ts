import { describe, expect, it } from 'vitest'
import { explainGrants, grantAccess, PERMISSIONS, renamedGrants, type Caller, type DecidingGrant, type GrantsRenamed } from '../src/access/index.ts'

// What a board and Vercel's API both run when a channel is renamed: the grants as the rename
// leaves them, so the channel keeps its access. Who may do what is `grantAccess`'s answer, the
// one a request is checked against, before and after.
type Stored = DecidingGrant & { id: string }
const ada: Caller = { kind: 'user', userId: 'ada' }
const bob: Caller = { kind: 'user', userId: 'bob' }
const run: Caller = { kind: 'github', repository: 'acme/web' }
const g1: Stored = { id: 'g1', principals: [{ kind: 'all-users' }], can: { '*': 'all' } }
const mine: Stored = { id: 'g4', principals: [{ kind: 'user', userId: 'ada' }], can: { 'security/': 'all' } }
const lock: Stored = { id: 'g5', principals: [{ kind: 'everyone' }], can: { 'security/': [] } }

/** What `caller` may do in each channel under `grants`, read once: null for one nothing lets in. */
const mayIn = (grants: readonly Stored[], caller: Caller) => {
  const access = grantAccess({ caller, grants, member: caller.kind === 'user' })
  return (channel: string) => (access === null ? null : PERMISSIONS.filter((permission) => access.caller.can(permission, channel)).join(','))
}
const may = (grants: readonly Stored[], caller: Caller, channel: string) => mayIn(grants, caller)(channel)
/** `grants` with each changed one's `can` replaced. */
const written = (grants: readonly Stored[], changed: GrantsRenamed['first']): Stored[] =>
  grants.map((grant) => ({ ...grant, can: changed.find((one) => one.id === grant.id)?.can ?? grant.can }))
const renamed = (grants: readonly Stored[], from: string, to: string, under = { from: false, to: false }) => {
  const result = renamedGrants({ grants, from, to, under })
  if ('refused' in result) throw new Error(`refused: ${JSON.stringify(result.refused)}`)
  return result
}

describe('renamedGrants', () => {
  it("renames a private channel's two grants with it, adding none", () => {
    const result = renamed([g1, mine, lock], 'security', 'plans/security')
    expect(result.then).toEqual([
      { id: 'g4', can: { 'plans/security/': 'all' } },
      { id: 'g5', can: { 'plans/security/': [] } },
    ])
    // Written first, each keeps its old line too: the channel is closed at both paths until it has moved.
    expect(result.first).toEqual([
      { id: 'g4', can: { 'plans/security/': 'all', 'security/': 'all' } },
      { id: 'g5', can: { 'plans/security/': [], 'security/': [] } },
    ])
    expect(result.patterns.sort()).toEqual(['plans/security/', 'security/'])
    const after = written([g1, mine, lock], result.then)
    expect(may(after, ada, 'plans/security')).toBe(may([g1, mine, lock], ada, 'security'))
    expect(may(after, bob, 'plans/security')).toBe('')
    // Its old path is free, and open again.
    expect(may(after, bob, 'security')).toBe(may([g1], bob, 'security'))
  })

  it('renames a line for the channel alone, and leaves a board with no line for it as it is', () => {
    const bot: Stored = { id: 'g6', principals: [{ kind: 'github', repository: 'acme/web' }], can: { 'ci/builds': ['post'], 'dev/': ['read'] } }
    expect(renamed([g1, bot], 'ci/builds', 'builds')).toEqual({
      first: [{ id: 'g6', can: { builds: ['post'], 'ci/builds': ['post'], 'dev/': ['read'] } }],
      then: [{ id: 'g6', can: { builds: ['post'], 'dev/': ['read'] } }],
      patterns: ['builds', 'ci/builds'],
    })
    expect(renamed([g1, bot], 'dev/notes', 'dev/log')).toEqual({ first: [], then: [], patterns: [] })
    expect(renamed([g1], 'notes', 'plans/notes')).toEqual({ first: [], then: [], patterns: [] })
  })

  it("copies the lines of a folder the channel leaves onto it, and leaves the folder's", () => {
    const result = renamed([g1, mine, lock], 'security/incidents', 'incidents')
    expect(result.first).toEqual(result.then)
    expect(result.then).toEqual([
      { id: 'g4', can: { 'incidents/': 'all', 'security/': 'all' } },
      { id: 'g5', can: { 'incidents/': [], 'security/': [] } },
    ])
    expect(result.patterns).toEqual(['incidents/'])
    const after = written([g1, mine, lock], result.then)
    expect(may(after, bob, 'incidents')).toBe('')
    expect(may(after, ada, 'incidents')).toBe(may([g1, mine, lock], ada, 'security/incidents'))
  })

  it("keeps a subtree's lines where a channel is still under them, and writes none that already decide", () => {
    // `security/incidents` stays, so the lock stays for it, and is copied for the renamed channel.
    const first = renamed([g1, mine, lock], 'security', 'vault', { from: true, to: false })
    expect(first.then).toEqual([
      { id: 'g4', can: { 'security/': 'all', 'vault/': 'all' } },
      { id: 'g5', can: { 'security/': [], 'vault/': [] } },
    ])
    const moved = written([g1, mine, lock], first.then)
    // Its channel follows it under the same lock: nothing to copy, though a channel is under `vault/`.
    expect(renamed(moved, 'security/incidents', 'vault/incidents', { from: false, to: false })).toEqual({ first: [], then: [], patterns: [] })
    // And back: the lines are there already, so the ones at `vault/` only go.
    expect(renamed(moved, 'vault', 'security', { from: false, to: true }).then).toEqual([
      { id: 'g4', can: { 'security/': 'all' } },
      { id: 'g5', can: { 'security/': [] } },
    ])
  })

  it('refuses a rename the channel could not keep its access through, saying why', () => {
    const refusal = (grants: Stored[], from: string, to: string, under = { from: false, to: false }, max?: number) => {
      const result = renamedGrants({ grants, from, to, under, ...(max === undefined ? {} : { max }) })
      return 'refused' in result ? result.refused : null
    }
    const bot: Stored = { id: 'g6', principals: [{ kind: 'github', repository: 'acme/web' }], can: { 'ci/builds/': ['post'] } }
    const readers: Stored = { id: 'g7', principals: [{ kind: 'user', userId: 'bob' }], can: { 'ci/': ['read'] } }
    // The run posts by `ci/builds/` and bob reads by `ci/`: only one of them fits at `builds/`.
    expect(refusal([g1, bot, readers], 'ci/builds', 'builds')).toEqual({ reason: 'nested', patterns: ['ci/builds/', 'ci/'] })
    // A lock decides for everyone, so nothing behind it does.
    expect(refusal([g1, mine, lock, { ...readers, can: { 'security/x/': ['read'] } }], 'security/x/y', 'y')).toEqual({ reason: 'nested', patterns: ['security/x/', 'security/'] })
    expect(refusal([g1, { ...mine, can: { 'security/x/': 'all' } }, { ...lock, can: { 'security/x/': [] } }, { ...readers, can: { 'security/': ['read'] } }], 'security/x/y', 'y')).toBeNull()
    // A grant that names the new path already would decide it instead.
    const named: Stored = { id: 'g8', principals: [{ kind: 'user', userId: 'bob' }], can: { 'vault/': ['read'] } }
    expect(refusal([g1, mine, lock, named], 'security', 'vault')).toEqual({ reason: 'granted', pattern: 'vault/' })
    expect(refusal([g1, mine, lock, { ...named, can: { vault: ['read'] } }], 'security', 'vault')).toEqual({ reason: 'granted', pattern: 'vault' })
    // The lock would close a channel that's under the new path already.
    expect(refusal([g1, mine, lock], 'security', 'vault', { from: false, to: true })).toEqual({ reason: 'channel', pattern: 'vault/' })
    // A grant with no room for the new path's line.
    expect(refusal([g1, mine, lock], 'security', 'vault', { from: false, to: false }, 1)).toEqual({ reason: 'full', grant: 'g4' })
  })

  // Every rename over every small set of grants, for every caller: a brute-force check of what
  // `renamedGrants` promises, with nothing of its own reasoning in it.
  const RENAMES: [string, string][] = [
    ['a', 'c'],
    ['a/b', 'c'],
    ['a/b', 'b/a'],
    ['a/b/c', 'c'],
    ['a/b/c', 'a/c'],
    ['a/b', 'a/c'],
    ['a', 'a/b'],
    ['a/b', 'a'],
    ['c', 'a/b'],
  ]
  const CHANNELS = ['a', 'a/b', 'a/b/c', 'a/c', 'b', 'b/a', 'c', 'c/d', 'a/b/d']
  const PRINCIPALS: Stored['principals'][number][] = [{ kind: 'user', userId: 'ada' }, { kind: 'github', repository: 'acme/web' }, { kind: 'all-users' }, { kind: 'everyone' }]
  const GIVES = [[], ['read'], 'all'] as const
  const CALLERS = [ada, bob, run]
  const covers = (pattern: string | null, channel: string) =>
    pattern !== null && (pattern === '*' || pattern === channel || (pattern.endsWith('/') && (channel === pattern.slice(0, -1) || channel.startsWith(pattern))))
  /** Each subtree and exact pattern on the way to `path`. */
  const patternsTo = (path: string) => path.split('/').flatMap((_, index, parts) => [`${parts.slice(0, index + 1).join('/')}/`, ...(index === parts.length - 1 ? [path] : [])])

  /** Checks one rename of one set of grants against the promise; answers whether it was refused. */
  function check(grants: Stored[], from: string, to: string, others: string[]): boolean {
    const under = (path: string) => others.some((channel) => channel.startsWith(`${path}/`))
    const result = renamedGrants({ grants, from, to, under: { from: under(from), to: under(to) } })
    if ('refused' in result) return true
    const first = written(grants, result.first)
    const then = written(grants, result.then)
    const say = () => JSON.stringify({ grants, from, to, others, result })
    for (const caller of CALLERS) {
      const facts = { caller, grants, member: caller.kind === 'user' }
      // Whoever a line of the old path decided for keeps what it had; anyone else gets what the new path gave.
      const decided = explainGrants(facts, from).pattern
      const kept = decided !== null && covers(decided, from) && !covers(decided, to)
      const [before, between, after] = [grants, first, then].map((state) => mayIn(state, caller)) as [ReturnType<typeof mayIn>, ReturnType<typeof mayIn>, ReturnType<typeof mayIn>]
      const expected = kept ? before(from) : before(to)
      // Written first, nothing changes for a channel that's there; with the channel at its new path, it's as promised.
      if (between(from) !== before(from)) throw new Error(`${caller.kind} at ${from} before the rename: ${say()}`)
      if (between(to) !== expected) throw new Error(`${caller.kind} at ${to} before the old lines go: ${say()}`)
      if (after(to) !== expected) throw new Error(`${caller.kind} at ${to}: ${say()}`)
      for (const channel of others)
        for (const state of [between, after]) if (state(channel) !== before(channel)) throw new Error(`${caller.kind} at ${channel}, another channel: ${say()}`)
    }
    // Whoever renames needs manage wherever a line changes: each is named.
    for (const state of [result.first, result.then])
      for (const { id, can } of state) {
        const before = grants.find((grant) => grant.id === id)!.can
        for (const pattern of new Set([...Object.keys(can), ...Object.keys(before)]))
          if (JSON.stringify(can[pattern]) !== JSON.stringify(before[pattern]) && !result.patterns.includes(pattern)) throw new Error(`${pattern} changed, unnamed: ${say()}`)
      }
    return false
  }

  it('keeps every caller what it had, over every pair of one-line grants and every rename', () => {
    let renamedCount = 0
    let refused = 0
    for (const [from, to] of RENAMES) {
      const patterns = ['*', ...new Set([...patternsTo(from), ...patternsTo(to)])]
      const lines = patterns.flatMap((pattern) => PRINCIPALS.flatMap((principal) => GIVES.map((gives) => ({ principals: [principal], can: { [pattern]: gives } }))))
      const rest = CHANNELS.filter((channel) => channel !== from && channel !== to)
      for (let one = 0; one < lines.length; one++)
        for (let two = one; two < lines.length; two++) {
          const grants: Stored[] = [g1, { id: 'g4', ...lines[one]! }, ...(two === one ? [] : [{ id: 'g5', ...lines[two]! }])]
          for (const others of [[], rest]) check(grants, from, to, others) ? refused++ : renamedCount++
        }
    }
    // Most renames go through: a rule that refused them all would keep the promise too.
    expect(renamedCount).toBeGreaterThan(refused)
    expect(refused).toBeGreaterThan(0)
  })

  it('keeps it over random sets of grants with several lines each', () => {
    // A small generator with a fixed seed, so a failure names a case that fails again.
    let seed = 0x2f6e2b1
    const random = (below: number) => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0
      return (seed >>> 8) % below
    }
    const pick = <T>(from: readonly T[]) => from[random(from.length)]!
    let renamedCount = 0
    for (let round = 0; round < 6000; round++) {
      const [from, to] = pick(RENAMES)
      const patterns = ['*', ...new Set([...patternsTo(from), ...patternsTo(to)])]
      const grants: Stored[] = [g1]
      for (let made = 0, count = 1 + random(4); made < count; made++) {
        const can: Record<string, (typeof GIVES)[number]> = {}
        for (let line = 0, lines = 1 + random(3); line < lines; line++) can[pick(patterns)] = pick(GIVES)
        grants.push({ id: `g${made + 4}`, principals: random(4) === 0 ? [pick(PRINCIPALS), pick(PRINCIPALS)] : [pick(PRINCIPALS)], can })
      }
      const others = CHANNELS.filter((channel) => channel !== from && channel !== to && random(2) === 0)
      if (!check(grants, from, to, others)) renamedCount++
    }
    expect(renamedCount).toBeGreaterThan(1500)
  })
})
