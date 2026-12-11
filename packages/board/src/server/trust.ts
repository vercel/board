import { reducer } from 'experimental-a2'
import { createServer } from 'experimental-a2/server'
import type { Protocol } from '../api/protocol.ts'
import type { GrantView, PrincipalView } from '../api/routes.ts'
import { ACCESS_SESSION, accessContract, type AccessEvent } from '../contract/contract.ts'
import { checkGrantChange, compileAccess, parseCan, renamedGrants, type Access, type GrantShape, type GrantsRenameRefusal, type WrittenCan } from './access.ts'
import {
  checkCan,
  checkGrant,
  checkPrincipal,
  GITHUB_ISSUER,
  grantIssuers,
  issuerName,
  joined,
  principalKey,
  removes,
  workflowPath,
  type GrantPrincipal,
  type Known,
  type StoredGrant,
} from './auth.ts'
import type { Identity, Trust } from './backend.ts'
import type { Decided } from './policy.ts'
import { whileHeadMoves } from './writes.ts'
import { badRequest, forbidden, HttpError, notFound } from './errors.ts'

/** A grant as the fold keeps it: `event` is the index of the event that made it, null for the one the board starts with. */
type GrantRow = { id: number; event: number | null; principals: GrantPrincipal[]; can: WrittenCan; by: string | null; at: number | null }
/** Grants by ID, and the next ID. The log keeps every event. */
export type AccessState = {
  grants: Record<string, GrantRow>
  nextGrant: number
}

/**
 * The grants a board starts with, as a team's board in Vercel's API does: g1, every person may do
 * everything (no team roles cap it here), g2, every project on the board's team, in every
 * environment, reads, posts, reacts, labels, and syncs everywhere, and g3, every app on the team,
 * reads, posts, reacts, and labels. A local board has no apps, so g3 names no one here, but the
 * defaults are the same everywhere. Revoke or change them like any other.
 */
const STARTING_GRANTS: Record<string, GrantRow> = {
  1: { id: 1, event: null, principals: [{ kind: 'all-users' }], can: { '*': 'all' }, by: null, at: null },
  2: {
    id: 2,
    event: null,
    principals: [{ kind: 'all-projects', environments: ['production', 'preview', 'development'] }],
    can: { '*': ['read', 'post', 'react', 'label', 'sync'] },
    by: null,
    at: null,
  },
  3: { id: 3, event: null, principals: [{ kind: 'all-apps' }], can: { '*': ['read', 'post', 'react', 'label'] }, by: null, at: null },
}

/** The access session before its first event: the grants every board starts with. */
export const startingAccess = (): AccessState => ({ grants: structuredClone(STARTING_GRANTS), nextGrant: 4 })

/** The access session's fold. */
export function foldAccess(state: AccessState, event: AccessEvent): AccessState {
  const at = new Date(event.createdAt).getTime()
  switch (event.type) {
    // From before grants named principals, and from when boards issued tokens: they let no one in now.
    case 'grant.set':
    case 'grant.revoked':
    case 'token.minted':
    case 'token.revoked':
      break
    case 'grant.created': {
      const { principals, can, by } = event.payload
      const id = state.nextGrant++
      state.grants[id] = { id, event: event.index, principals: principals as GrantPrincipal[], can: can as WrittenCan, by, at }
      break
    }
    case 'grant.updated': {
      const { id, principals, can, by } = event.payload
      const row = state.grants[id]
      if (row) Object.assign(row, { principals: principals as GrantPrincipal[], can: can as WrittenCan, by, at })
      break
    }
    case 'grant.deleted':
      delete state.grants[event.payload.id]
      break
  }
  return state
}

export const accessReducer = reducer({
  contract: accessContract,
  // v4 since it keeps no tokens: the grants are folded again from the log, without them.
  name: 'board.access.v4',
  initialState: startingAccess(),
}).fold(foldAccess)

const grantId = (id: number) => `g${id}`
/** The index a grant's ID names: `g12` for 12. Null for one that names none. */
function indexOf(id: string): number | null {
  const found = /^g([1-9]\d{0,15})$/.exec(id)
  return found ? Number(found[1]) : null
}

/** A principal as views show it: the IDs, and the names the board knows, which on a local board are none. */
function principalView(principal: GrantPrincipal): PrincipalView {
  switch (principal.kind) {
    case 'user':
      return { kind: 'user', userId: principal.userId, email: principal.email ?? null }
    case 'project':
      return { kind: 'project', projectId: principal.projectId, name: principal.name ?? null, environments: [...principal.environments], teamId: principal.teamId ?? null }
    case 'github':
      return { ...principal, repositoryId: principal.repositoryId ?? null }
    case 'oidc':
      return { kind: 'oidc', issuer: principal.issuer, claims: Object.fromEntries(Object.entries(principal.claims).map(([name, value]) => [name, typeof value === 'string' ? value : [...value]])) }
    case 'all-projects':
      return { kind: 'all-projects', environments: [...principal.environments] }
    case 'app':
      return { kind: 'app', clientId: principal.clientId, name: principal.name ?? null }
    default:
      return { kind: principal.kind }
  }
}

const grantView = (row: GrantRow): GrantView => ({
  id: grantId(row.id),
  principals: row.principals.map(principalView),
  can: Object.fromEntries(Object.entries(row.can).map(([pattern, grant]) => [pattern, grant === 'all' ? 'all' : [...grant]])) as GrantView['can'],
  // A local board has no team roles.
  capped: false,
  by: row.by,
  at: row.at === null ? null : new Date(row.at).toISOString(),
})

const storedGrant = (row: GrantRow): StoredGrant => ({ id: grantId(row.id), principals: row.principals, can: row.can })

/**
 * The principal an explain query names, as a token of its would make it: a person by user ID, a
 * project's deployment in one environment (production unless it says) on the board's team, a
 * repository's run with what it says of its workflow, branch (main unless it says), and event, or an issuer's token with
 * its claims. A board that verifies tokens itself looks no names up, so a name is a 400.
 */
function principalNamed(query: Protocol['explain']['input'], team: string | null, logins: boolean): Known {
  if (query.user !== undefined) {
    if (query.user.includes('@')) {
      if (!logins) throw badRequest(`this board can't look up ${query.user}: it verifies tokens itself, so name the user by ID`)
      // Where people are their logins, one is the user's ID, as a grant keeps it.
      const login = query.user.toLowerCase()
      return { id: `vercel:user:${login}`, kind: 'person', handle: login }
    }
    return { id: `vercel:user:${query.user}`, kind: 'person', handle: query.user }
  }
  if (query.project !== undefined) {
    if (!/^prj_[A-Za-z0-9]+$/.test(query.project)) throw badRequest(`this board can't look up the project ${query.project}: it verifies tokens itself, so name it by ID, prj_…`)
    const environment = query.environment ?? 'production'
    const claims = { project_id: query.project, environment, ...(team !== null ? { owner_id: team } : {}) }
    return { id: `vercel:project:${query.project}:${environment}`, kind: 'deployment', handle: query.project, facts: { issuer: 'vercel', iss: '', claims, ...(team !== null ? { team } : {}) } }
  }
  if (query.github !== undefined) {
    const repository = query.github
    const claims: Record<string, string> = { repository }
    // A run on main unless the query says, in its workflow_ref and its ref alike.
    const branch = query.branch ?? 'main'
    if (query.workflow !== undefined) claims.workflow_ref = `${repository}/${workflowPath(query.workflow)}@refs/heads/${branch}`
    claims.ref = `refs/heads/${branch}`
    if (query.event !== undefined) claims.event_name = query.event
    return { id: `github:repo:${repository}`, kind: 'workflow', handle: repository, facts: { issuer: 'github', iss: GITHUB_ISSUER, claims } }
  }
  const iss = query.oidc!
  const claims: Record<string, string> = {}
  for (const pair of query.claim ?? []) {
    const at = pair.indexOf('=')
    if (at <= 0) throw badRequest(`a claim is name=value, and ${pair} isn't one`)
    claims[pair.slice(0, at)] = pair.slice(at + 1)
  }
  let name: string
  try {
    name = issuerName(iss)
  } catch {
    throw badRequest(`an oidc issuer is an https URL, got ${iss}`)
  }
  return { id: `oidc:${name}:${claims.sub ?? 'explain'}`, kind: 'workflow', handle: claims.sub ?? 'oidc', facts: { issuer: 'oidc', iss, claims } }
}

/**
 * Whether `principal` is the board's owner: its local user, the one a local issuer (`vb serve`'s)
 * mints a token for. A host's verifier can return any ID, `local:user:` ones included, so what it
 * made is never the owner. Everyone else, a person on the team included, changes grants as
 * `manage` lets them, so a grant on people holds against people.
 */
const isOwner = (principal: Identity['principal']) => principal.kind === 'person' && principal.id.startsWith('local:user:') && principal.facts?.issuer !== 'host'

/** Whether `identity` may list the grants: `manage` at `*`, or the owner, as far as its `x-board-can` allows. */
function lists({ principal }: Identity): boolean {
  if (principal.access.at('manage', '*')) return true
  return isOwner(principal) && (principal.scope === undefined || compileAccess(parseCan(principal.scope)).at('manage', '*'))
}

/** A 403 unless `identity` may list the grants. */
function mayList(identity: Identity, what: string) {
  if (!lists(identity)) throw forbidden(`this token can't ${what}: it needs manage at *`)
}

/**
 * What a caller that may not list the grants is told when it can't `what` one: the same for a grant
 * beyond its reach as for one that isn't there, since grant IDs count up and a difference maps them.
 */
const unreachable = (what: string) => forbidden(`this token can't ${what}: it needs manage wherever that grant reaches`)

/** A principal's access under `grants`, narrowed by its `x-board-can`: what a grant write judges by, on the snapshot it appends to. */
type AccessIn = (principal: Known, grants: readonly StoredGrant[]) => Promise<Access | null>

/** `grants` with no `everyone` in them: what a caller's own limits are, its role, its grants and its groups', and its `x-board-can`. */
const withoutEveryone = (grants: readonly StoredGrant[]): StoredGrant[] =>
  grants.flatMap((grant) => {
    const principals = grant.principals.filter((principal) => principal.kind !== 'everyone')
    return principals.length === 0 ? [] : [{ ...grant, principals }]
  })

/**
 * What the caller may do on `grants`, the snapshot its write appends to (`caller`), and by its own
 * limits alone (`own`): null for an owner no `x-board-can` narrows. A 403 when it may do nothing.
 */
async function changerAccess({ principal }: Identity, grants: readonly StoredGrant[], accessIn: AccessIn): Promise<{ caller: Access; own: Access } | null> {
  if (isOwner(principal)) {
    if (principal.scope === undefined) return null
    const scoped = compileAccess(parseCan(principal.scope))
    return { caller: scoped, own: scoped }
  }
  const [caller, own] = await Promise.all([accessIn(principal, grants), accessIn(principal, withoutEveryone(grants))])
  if (caller === null || own === null) throw forbidden("this token can't change grants: it may do nothing on this board")
  return { caller, own }
}

const NO_ACCESS = compileAccess([])

/** What a grant write is judged by: the caller's access on the grants it appends to, and, where a lockout is judged, on the grants it'd leave. */
type Standing = { caller: Access; own: Access; then?: { caller: Access; own: Access } }

/**
 * What `identity`'s grant write is judged by on `before`, the grants it appends to: null for an
 * owner no `x-board-can` narrows. With `left`, the grants as the write would leave them, a lockout
 * is judged too: a caller that says `lockMeOut` passes none.
 */
async function standingOf(identity: Identity, before: readonly StoredGrant[], accessIn: AccessIn, left?: readonly StoredGrant[]): Promise<Standing | null> {
  const access = await changerAccess(identity, before, accessIn)
  if (access === null || left === undefined) return access
  const { principal } = identity
  // An owner's access is its `x-board-can`, which no grant changes.
  if (isOwner(principal)) return { ...access, then: access }
  const [caller, own] = await Promise.all([accessIn(principal, left), accessIn(principal, withoutEveryone(left))])
  return { ...access, then: { caller: caller ?? NO_ACCESS, own: own ?? NO_ACCESS } }
}

/** How a refusal names a grant write: `what` after "can't" (`revoke g5`), and `doing` as what would do something (`revoking g5`). */
type Named = { what: string; doing: string }
const THIS_GRANT: Named = { what: 'this grant', doing: 'this grant' }

/**
 * A refusal unless `standing` may change grants so, with `after` as they'd be:
 * `checkGrantChange`'s rule, which Vercel's API runs too. `changed` is a grant made or widened,
 * `revoked` one revoked, removed from, or updated, as it was. What the caller may not do is a 403;
 * what it may, and couldn't take back, a 409 `grant_lockout`. A refusal that involves a stored
 * grant names its patterns only to whoever may list the grants.
 */
function judge(
  identity: Identity,
  standing: Standing | null,
  change: { changed?: { can: WrittenCan }; revoked?: { can: WrittenCan } },
  after: readonly GrantShape[],
  { what, doing }: Named = THIS_GRANT,
) {
  if (standing === null) return
  const refused = checkGrantChange({ ...standing, after, ...change })
  if (refused?.reason === 'reach') {
    if (change.revoked && !lists(identity)) throw unreachable(what)
    throw forbidden(`${change.revoked ? `this token can't ${what}: it` : what} reaches ${refused.pattern}, where you can't manage grants`)
  }
  if (refused?.reason === 'lockout') {
    const where = change.revoked && !lists(identity) ? 'where it reaches' : `in ${refused.pattern}`
    throw new HttpError(409, 'grant_lockout', `${doing} would leave you unable to manage grants ${where}`, {
      hint: 'Name yourself with manage there, in a grant made before it or in the same write. Or send lockMeOut to go ahead: only someone who still manages grants there could change it then.',
    })
  }
  if (refused) throw forbidden(`you can't let anyone in: everyone gets ${refused.permission} in ${refused.pattern}, which you can't`)
}

/** `judge`, for a write that asks once: on `before`, the grants it appends to, and for a lockout, on `left`. */
async function mayGrant(
  identity: Identity,
  change: { changed?: { can: WrittenCan }; revoked?: { can: WrittenCan } },
  before: readonly StoredGrant[],
  after: readonly GrantShape[],
  accessIn: AccessIn,
  named: Named = THIS_GRANT,
  left?: readonly StoredGrant[],
) {
  judge(identity, await standingOf(identity, before, accessIn, left), change, after, named)
}

/** The event that sets a grant's `can`, whom it names left as it is: a rename's, written as whoever renames. */
const canSet = (state: AccessState, { id, can }: { id: string; can: WrittenCan }, identity: Identity) => ({
  type: 'grant.updated' as const,
  payload: { id: indexOf(id)!, principals: state.grants[indexOf(id)!]!.principals as never, can: can as never, by: identity.actor.id },
})

/** An oidc principal: naming one makes the board fetch its issuer's keys, so it takes manage everywhere. */
const namesIssuer = (principals: readonly GrantPrincipal[]) => principals.some((principal) => principal.kind === 'oidc')
const ISSUER: Named = { what: 'naming an oidc issuer', doing: 'naming an oidc issuer' }

/**
 * The event that makes `input`'s change to a grant in `state`, or why it can't: manage at its
 * patterns, and to add principals or set `can`, what making it would take, and manage everywhere to
 * name an oidc issuer. A removal goes by who a principal is; an add joins one the grant names
 * already. `issuers` are the ones the board's rules trust.
 */
async function updated(identity: Identity, state: AccessState, { id, add, remove, can, lockMeOut }: Protocol['updateGrant']['input'], issuers: readonly string[], accessIn: AccessIn, team: string | null, logins: boolean) {
  const index = indexOf(id)
  const row = index === null ? undefined : state.grants[index]
  if (!row) {
    // One that isn't there is only news to whoever may list them.
    if (!lists(identity)) throw unreachable(`update ${id}`)
    throw notFound(`grant not found: ${id}`, 'grant_not_found')
  }
  const before = Object.values(state.grants).map(storedGrant)
  const named: Named = { what: `update ${id}`, doing: `updating ${id}` }
  // Whom it names is only news to someone who may change it: reach first, before any removal is checked.
  await mayGrant(identity, { revoked: row }, before, before.filter((other) => other.id !== storedGrant(row).id), accessIn, named)
  const others = grantIssuers(Object.values(state.grants).filter((other) => other.id !== row.id).map(storedGrant))
  let principals = [...row.principals]
  for (const input of remove ?? []) {
    const removal = checkPrincipal(input, [...issuers, ...others], true, null, logins)
    const kept = principals.filter((principal) => !removes(removal, principal))
    if (kept.length === principals.length) throw badRequest(`${id} doesn't name that ${removal.kind} principal`, 'not_in_grant')
    principals = kept
  }
  for (const input of add ?? []) {
    // Checked against every issuer it would sit beside: its own grant's, and those it adds before it.
    const added = checkPrincipal(input, [...issuers, ...others, ...grantIssuers([{ principals }])], false, team, logins)
    const at = principals.findIndex((principal) => joined(added, principal) !== null)
    if (at === -1) principals.push(added)
    else principals[at] = joined(added, principals[at]!)!
  }
  if (principals.length === 0) throw badRequest(`that leaves ${id} naming no one: revoke it instead`, 'grant_empty')
  if (principals.length > 32) throw badRequest('a grant names at most 32 principals', 'invalid_grant')
  const next = can === undefined ? row.can : checkCan(can)
  // As it was, it's lifted, so it's judged by reach; adding principals or setting `can` widens it too.
  const after = [...before.filter((other) => other.id !== storedGrant(row).id), { id: storedGrant(row).id, principals, can: next }]
  const widens = add !== undefined || can !== undefined
  await mayGrant(identity, { revoked: row, ...(widens ? { changed: { can: next } } : {}) }, before, after, accessIn, named, lockMeOut ? undefined : after)
  if (namesIssuer(principals.filter((principal) => !row.principals.includes(principal)))) await mayGrant(identity, { changed: { can: { '*': 'all' } } }, before, after, accessIn, ISSUER)
  return { type: 'grant.updated' as const, payload: { id: row.id, principals: principals as never, can: next as never, by: identity.actor.id } }
}

/**
 * A 403 unless `identity` may change the grants as a rename would, on `before`, the grants it
 * appends to. A rename writes lines in grants, so whoever renames is judged as for a grant write
 * of their own, by `checkGrantChange`'s reach: `manage` at each pattern a line is written or
 * taken out at, and at every more specific spot under it by their own limits, so no line reaches
 * where they couldn't put one. It names no one new, so like a removal it's judged by reach alone.
 * Where it failed is only news to whoever may list the grants.
 */
async function mayRename(identity: Identity, { from }: Renaming, patterns: readonly string[], before: readonly StoredGrant[], after: readonly GrantShape[], accessIn: AccessIn) {
  if (patterns.length === 0) return
  const standing = await changerAccess(identity, before, accessIn)
  if (standing === null) return
  const refused = checkGrantChange({ ...standing, after, revoked: { can: Object.fromEntries(patterns.map((pattern) => [pattern, []])) } })
  if (!refused) return
  throw forbidden(
    lists(identity)
      ? `this token can't rename ${from}: its grants would change at ${refused.pattern}, where you can't manage grants`
      : `this token can't rename ${from}: it needs manage wherever the channel's grants would change`,
  )
}

/** `grants` with each of `changes` in place of the grant it changes. */
const withCans = (grants: readonly StoredGrant[], changes: readonly { id: string; can: WrittenCan }[]): StoredGrant[] =>
  grants.map((grant) => {
    const change = changes.find((one) => one.id === grant.id)
    return change ? { ...grant, can: change.can } : grant
  })

/** A channel's rename, as the grants see it: its paths, and whether another channel is under each. */
export type Renaming = { from: string; to: string; under: { from: boolean; to: boolean } }
/** The lines a rename wrote for a channel's new path, each by its grant: what's taken back when the channel doesn't move. */
export type Brought = { id: string; pattern: string }[]

/** Why a channel can't keep its access through a rename, as a board answers it: 409 `channel_granted`. */
function renameRefused(refused: GrantsRenameRefusal, { from }: Renaming): HttpError {
  const refusal = (message: string, hint: string) => new HttpError(409, 'channel_granted', message, { hint })
  switch (refused.reason) {
    case 'nested':
      return refusal(
        `grants at ${refused.patterns[0]} and ${refused.patterns[1]} both decide ${from}, and only one can go with it`,
        `Change the grants at one of them first, or close ${refused.patterns[0]} to everyone, so it decides alone.`,
      )
    case 'granted':
      return refusal(`a grant names ${refused.pattern} already, and would decide ${from} there`, 'Change that grant first, or rename it to another path.')
    case 'channel':
      return refusal(`a channel is under ${refused.pattern} already, which the grants of ${from} would reach`, 'Rename it to a path with no channel under it.')
    case 'full':
      return refusal(`a grant that reaches ${from} has no room for another pattern`, 'Take a pattern out of that grant first.')
  }
}

/**
 * The board's grants, in session `access` of its log: what a local board answers for them, and
 * what board() checks requests against. `accessNow`: what a principal may do now, under board()'s
 * defaults and the grants.
 */
export function createTrust(options: {
  store: Parameters<typeof createServer>[0]['store']
  /** What a principal may do now, or under `grants`, the snapshot a grant write appends to. */
  accessNow: (principal: Known, grants?: readonly StoredGrant[]) => Promise<Access | null>
  /** What decides a channel for a principal, under board()'s grants. */
  explain: (principal: Known, channel: string) => Promise<Decided>
  /** The board's own Vercel team, where it's known: a project a grant names is kept on it, and one explain names is taken to be on it. */
  team: () => Promise<string | null>
  /** Whether board()'s verifier names people by their logins: a grant then names a user by one. */
  logins?: () => boolean
}) {
  const logins = () => options.logins?.() ?? false
  const accessIn: AccessIn = (principal, grants) => options.accessNow(principal, grants)
  const session = createServer({ contract: accessContract, store: options.store }).session(ACCESS_SESSION)
  const read = async () => (await session.state(accessReducer)).state
  /** The grants as they are now, and the index a conditional write holds them at. */
  const latest = () => session.state(accessReducer, { through: 'latest' })

  const trust: Trust = {
    async grants(): Promise<StoredGrant[]> {
      return Object.values((await read()).grants).map(storedGrant)
    },
  }

  /**
   * Makes `bodies`' grants in one append, all or none, in the order given. Each is judged on the
   * grants as they are when it lands (another write in between makes it look again), admission and
   * a lockout with all of them made: so a lock and the grant that keeps its maker in pass
   * together, whichever comes first.
   */
  async function create(identity: Identity, bodies: readonly Protocol['createGrants']['input']['grants'][number][], lockMeOut: boolean | undefined): Promise<GrantView[]> {
    const team = await options.team()
    const rows = await whileHeadMoves(async () => {
      const { state, index } = await latest()
      const before = Object.values(state.grants).map(storedGrant)
      const made: StoredGrant[] = []
      // Each against the issuers of the grants before it in the write too: two that name the same principals can't sit side by side.
      for (const body of bodies) made.push({ id: grantId(state.nextGrant + made.length), ...checkGrant(body, grantIssuers([...before, ...made]), team, logins()) })
      const after = [...before, ...made]
      const standing = await standingOf(identity, before, accessIn, lockMeOut ? undefined : after)
      made.forEach((grant, at) => {
        const named: Named = made.length === 1 ? THIS_GRANT : { what: `grant ${at + 1} of ${made.length}`, doing: `grant ${at + 1} of ${made.length}` }
        judge(identity, standing, { changed: grant }, after, named)
        // No lockout to judge here: the grant it stands for isn't one the write makes.
        if (namesIssuer(grant.principals)) judge(identity, standing && { caller: standing.caller, own: standing.own }, { changed: { can: { '*': 'all' } } }, after, ISSUER)
      })
      return session.append.ifLastIndex(index, ...made.map((grant) => ({ type: 'grant.created' as const, payload: { principals: grant.principals as never, can: grant.can as never, by: identity.actor.id } })))
    })
    const { grants } = await read()
    return rows.map((row) => {
      const made = Object.values(grants).find((grant) => grant.event === row.index)
      if (!made) throw new Error('a grant was made but its log has no record of it')
      return grantView(made)
    })
  }

  return {
    trust,
    async grants(identity: Identity): Promise<Protocol['grants']['output']> {
      mayList(identity, 'list grants')
      return { grants: Object.values((await read()).grants).sort((a, b) => a.id - b.id).map(grantView) }
    },
    async createGrant(identity: Identity, { lockMeOut, ...body }: Protocol['createGrant']['input']): Promise<Protocol['createGrant']['output']> {
      const [grant] = await create(identity, [body], lockMeOut)
      return { grant: grant! }
    },
    async createGrants(identity: Identity, { grants, lockMeOut }: Protocol['createGrants']['input']): Promise<Protocol['createGrants']['output']> {
      return { grants: await create(identity, grants, lockMeOut) }
    },
    async updateGrant(identity: Identity, input: Protocol['updateGrant']['input']): Promise<Protocol['updateGrant']['output']> {
      // On the grant as it is when it lands: an add or a remove in between makes it look again, so none is lost.
      const team = await options.team()
      const id = await whileHeadMoves(async () => {
        const { state, index } = await latest()
        const event = await updated(identity, state, input, [], accessIn, team, logins())
        await session.append.ifLastIndex(index, event)
        return event.payload.id
      })
      return { grant: grantView((await read()).grants[id]!) }
    },
    async explain(identity: Identity, query: Protocol['explain']['input']): Promise<Protocol['explain']['output']> {
      const named = query.user !== undefined || query.project !== undefined || query.github !== undefined || query.oidc !== undefined || query.app !== undefined
      // What anyone else may do shows the grants, which only those who may list them see.
      if (named) mayList(identity, 'explain what another principal may do')
      // A local board has no apps, so nothing lets one in, whatever its grants name.
      if (query.app !== undefined) return { channel: query.channel, pattern: null, over: [], level: null, grants: [], capped: null, can: [] }
      const { id, kind, handle, facts, scope } = identity.principal
      const principal: Known = named ? principalNamed(query, await options.team(), logins()) : { id, kind, handle, ...(facts ? { facts } : {}), ...(scope !== undefined ? { scope } : {}) }
      const decided = await options.explain(principal, query.channel)
      const { grants } = await read()
      // A grant names whom else it lets in: only those who may list grants see which decided.
      const shown = lists(identity) ? decided.grants : []
      return {
        channel: query.channel,
        pattern: decided.pattern,
        over: decided.over,
        level: decided.level,
        grants: shown.flatMap((grant) => {
          const row = grants[indexOf(grant.id) ?? 0]
          return row ? [grantView(row)] : []
        }),
        // A board on `a2()` has no team roles.
        capped: null,
        can: decided.permissions,
      }
    },
    /**
     * The first half of a channel's rename, before it moves: the lines that keep its access,
     * written for its new path beside the old ones, which changes no channel's access. A 409
     * `channel_granted` when it couldn't keep it, and a 403 for a caller that couldn't change
     * grants so itself (`mayRename`), judged on the grants it appends to. Answers the lines it
     * wrote, for `unrenamed`.
     * `renamedGrants`' rule, which Vercel's API runs in the rename itself.
     */
    async renaming(identity: Identity, rename: Renaming): Promise<Brought> {
      return whileHeadMoves(async () => {
        const { state, index } = await latest()
        const before = Object.values(state.grants).map(storedGrant)
        const result = renamedGrants({ grants: before, ...rename })
        if ('refused' in result) throw renameRefused(result.refused, rename)
        // Both halves' lines, before either is written: the old path's go once the channel has moved.
        await mayRename(identity, rename, result.patterns, before, withCans(before, result.first), accessIn)
        if (result.first.length === 0) return []
        await session.append.ifLastIndex(index, ...result.first.map((change) => canSet(state, change, identity)))
        return result.first.flatMap(({ id, can }) => {
          const before = state.grants[indexOf(id)!]!.can
          return Object.keys(can).flatMap((pattern) => (Object.hasOwn(before, pattern) ? [] : [{ id, pattern }]))
        })
      })
    },
    /**
     * The second half, once the channel is at its new path: the lines its old path no longer
     * needs go. Grants changed since so that the rule would refuse, or so that the renamer may no
     * longer take them out, are left as they are: lines too many, which close nothing that's there.
     */
    async renamed(identity: Identity, rename: Renaming): Promise<void> {
      await whileHeadMoves(async () => {
        const { state, index } = await latest()
        const before = Object.values(state.grants).map(storedGrant)
        const result = renamedGrants({ grants: before, ...rename })
        if ('refused' in result || result.then.length === 0) return
        const may = await mayRename(identity, rename, result.patterns, before, withCans(before, result.then), accessIn).then(
          () => true,
          (error: unknown) => {
            if (error instanceof HttpError && error.status === 403) return false
            throw error
          },
        )
        if (!may) return
        await session.append.ifLastIndex(index, ...result.then.map((change) => canSet(state, change, identity)))
      })
    },
    /** Takes back what `renaming` wrote, for a channel that didn't move: each line still there, from a grant that keeps another. */
    async unrenamed(identity: Identity, brought: Brought): Promise<void> {
      await whileHeadMoves(async () => {
        const { state, index } = await latest()
        const changes = [...new Set(brought.map(({ id }) => id))].flatMap((id) => {
          const row = state.grants[indexOf(id) ?? 0]
          if (!row) return []
          const taken = new Set(brought.filter((line) => line.id === id).map(({ pattern }) => pattern))
          const can = Object.fromEntries(Object.entries(row.can).filter(([pattern]) => !taken.has(pattern)))
          const kept = Object.keys(can).length
          return kept === 0 || kept === Object.keys(row.can).length ? [] : [{ id, can: can as WrittenCan }]
        })
        if (changes.length > 0) await session.append.ifLastIndex(index, ...changes.map((change) => canSet(state, change, identity)))
      })
    },
    async revokeGrant(identity: Identity, { id, lockMeOut }: Protocol['revokeGrant']['input']): Promise<Protocol['revokeGrant']['output']> {
      return whileHeadMoves(async () => {
        const { state, index } = await latest()
        const at = indexOf(id)
        const row = at === null ? undefined : state.grants[at]
        if (!row) {
          // One that isn't there is only news to whoever may list them.
          if (!lists(identity)) throw unreachable(`revoke ${id}`)
          return { revoked: false }
        }
        const before = Object.values(state.grants).map(storedGrant)
        const after = before.filter((other) => other.id !== storedGrant(row).id)
        await mayGrant(identity, { revoked: row }, before, after, accessIn, { what: `revoke ${id}`, doing: `revoking ${id}` }, lockMeOut ? undefined : after)
        await session.append.ifLastIndex(index, { type: 'grant.deleted', payload: { id: row.id, by: identity.actor.id } })
        return { revoked: true }
      })
    },
  }
}

export type BoardTrust = ReturnType<typeof createTrust>
