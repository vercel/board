import { describe, expect, it, vi } from 'vitest'
import { createServer } from 'experimental-a2/server'
import { ACCESS_SESSION, accessContract } from '../src/contract/contract.ts'
import { compileAccess, type Access } from '../src/server/access.ts'
import type { Identity } from '../src/server/backend.ts'
import { createRenames } from '../src/server/renames.ts'
import { createTrust } from '../src/server/trust.ts'
import { memory } from '../src/store/memory.ts'
import { caller, personToken, testBoard } from './harness.ts'

const ALL = ['read', 'post', 'react', 'label', 'sync', 'manage'] as const

describe("a local board's grants snapshot", () => {
  it('answers the same frozen grants until they change, and a new snapshot once they do', async () => {
    const board = testBoard()
    const grants = () => board.backend.trust.grants()
    // A request settles the first snapshot, as board() reads grants for it.
    expect((await caller(board.fetch, await personToken())('GET', '/me')).status).toBe(200)
    const first = await grants()
    expect(Object.isFrozen(first)).toBe(true)
    expect(await grants()).toBe(first)
    const { grant } = await board.createGrant({ principals: [{ kind: 'user', userId: 'u_ada' }], can: { 'dev/': ['read'] } })
    const second = await grants()
    expect(second).not.toBe(first)
    expect(second.some((one) => one.id === grant.id)).toBe(true)
    expect(await grants()).toBe(second)
    await board.updateGrant(grant.id, { can: { 'dev/': ['post'] } })
    const third = await grants()
    expect(third).not.toBe(second)
    expect(third.find((one) => one.id === grant.id)?.can).toEqual({ 'dev/': ['post'] })
    await board.revokeGrant(grant.id)
    const fourth = await grants()
    expect(fourth).not.toBe(third)
    expect(fourth.some((one) => one.id === grant.id)).toBe(false)
  })

  it('never serves stale grants when another instance or a direct write appends to the same store', async () => {
    const shared = memory()
    const board = testBoard({ store: shared })
    const ada = caller(board.fetch, await personToken('u_ada'))
    expect((await ada('GET', '/me')).body.can).toEqual({ '*': ALL })
    // A grant written outside this instance's session: another deployment on the same store.
    const log = createServer({ contract: accessContract, store: shared.log }).session(ACCESS_SESSION)
    await log.append({ type: 'grant.deleted', payload: { id: 1, by: 'local:user:julian' } })
    expect((await ada('GET', '/me')).body.can).toEqual({})
    await log.append({ type: 'grant.created', payload: { principals: [{ kind: 'user', userId: 'u_ada' }], can: { 'dev/': ['read'] }, by: 'local:user:julian' } })
    expect((await ada('GET', '/me')).body.can).toEqual({ 'dev/': ['read'] })
    await log.append({ type: 'grant.deleted', payload: { id: 4, by: 'local:user:julian' } })
    expect((await ada('GET', '/me')).body.can).toEqual({})

    // And a second board instance on the same store: its snapshot moves when the first writes.
    const pair = memory()
    const one = testBoard({ store: pair })
    const two = testBoard({ store: pair })
    const julian = caller(two.fetch, await personToken('u_julian'))
    expect((await julian('GET', '/me')).body.can).toEqual({ '*': ALL })
    await one.revokeGrant('g1')
    expect((await julian('GET', '/me')).body.can).toEqual({})
    const { grant } = await one.createGrant({ principals: [{ kind: 'user', userId: 'u_julian' }], can: { 'dev/': ['read'] } })
    expect((await julian('GET', '/me')).body.can).toEqual({ 'dev/': ['read'] })
    await one.revokeGrant(grant.id)
    expect((await julian('GET', '/me')).body.can).toEqual({})
  })

  it('decides a caller once per frozen grants snapshot and principal, across the checks of one write', async () => {
    const store = memory()
    const full: Access = compileAccess({ '*': ALL })
    const asked = vi.fn(async (_principal: unknown, _grants?: unknown): Promise<Access> => full)
    const access = createTrust({
      store: store.log,
      accessNow: asked,
      explain: async () => ({ pattern: '*', over: [], level: null, grants: [], permissions: [] }),
      team: async () => null,
      renames: createRenames(),
    })
    const principal = { id: 'vercel:user:u_ada', kind: 'person' as const, handle: 'ada', expiresAt: null, access: full, scope: '*=all' }
    const identity: Identity = {
      principal,
      author: { actor: principal.id, principal: principal.id, profile: null },
      actor: { id: principal.id, kind: 'person', handle: 'ada', name: 'ada', avatar: null },
    }
    await access.updateGrant(identity, { id: 'g1', can: { '*': 'all' } })
    // Earlier: access for the caller on the grants before and after the write, and again for its
    // own limits: 6 calls. Kept per snapshot: 4, the two arrays' two views each once.
    expect(asked).toHaveBeenCalledTimes(4)
    await access.updateGrant(identity, { id: 'g1', can: { '*': ['read'] } })
    // A new snapshot is a new decision, never the old answer.
    expect(asked).toHaveBeenCalledTimes(8)
  })
})
