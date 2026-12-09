import type { ManagedSyncView } from '@vercel/board'
import { describe, expect, it, vi } from 'vitest'
import { asksMirrors, mirrorCommands, mirrorOf } from '../inspector/store.ts'

// A channel mirrored in Slack, in the inspector: which of a channel's syncs the page shows, and its
// data module asking for one, hearing it was accepted, and stopping it, on Vercel's API as the
// tests stand it in. A board that runs no syncs itself is asked once.

const sync = (id: string, channel: string, state: ManagedSyncView['state'], more: Partial<ManagedSyncView> = {}): ManagedSyncView => ({
  id,
  channel,
  source: 'slack',
  slack: { app: 'slack/vercel', workspace: 'T1', channel: 'C1', name: 'web' },
  state,
  by: 'vercel:user:u_ada',
  createdAt: '2026-12-08T10:00:00.000Z',
  ...more,
})

/** The page's data module as a fresh load finds it, on a handle `make` makes: both from the same modules, so an error the board throws is one the page knows. */
async function load(which: 'vercel' | 'local') {
  vi.resetModules()
  // As much of a browser as the page asks for when it loads.
  vi.stubGlobal('document', { querySelector: () => null, addEventListener: () => {}, visibilityState: 'visible' })
  vi.stubGlobal('addEventListener', () => {})
  vi.stubGlobal('location', { origin: 'http://localhost:4747', host: 'localhost:4747', pathname: '/', search: '' })
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
  const [{ board }, { vercel }, { local }, { as, fakeMessageboard }, page, store] = await Promise.all([
    import('../src/server/index.ts'),
    import('../src/backend-vercel/index.default.ts'),
    import('../src/backend-local/index.ts'),
    import('./messageboard.ts'),
    import('../inspector/board.ts'),
    import('../inspector/store.ts'),
  ])
  const api = fakeMessageboard({ teamId: 'team_acme', accounts: { u_ada: { username: 'ada', name: 'Ada Lovelace' } } })
  const team = which === 'vercel' ? board({ backend: vercel({ team: 'team_acme', api: 'https://api.vercel.com', fetch: as(api, 'user:u_ada'), files: api.files }) }) : board({ backend: local({ memory: true }) })
  page.connect(team)
  return { page, team, api, mirror: (channel: string) => store.mirrorOf(page.getState(), channel) }
}

describe('a channel mirrored in Slack', () => {
  it('is the sync that runs, else the newest one waiting to be accepted, else one that stopped', () => {
    const of = (...syncs: ManagedSyncView[]) => mirrorOf({ syncs }, 'web')?.id
    expect(of(sync('stopped', 'web', 'paused'), sync('waiting', 'web', 'pending'), sync('running', 'web', 'active'))).toBe('running')
    expect(of(sync('stopped', 'web', 'paused'), sync('older', 'web', 'pending'), sync('newer', 'web', 'pending'))).toBe('newer')
    expect(of(sync('stopped', 'web', 'paused'))).toBe('stopped')
    // Another channel's, and a sync with another platform, aren't this channel's mirror.
    expect(of(sync('elsewhere', 'docs', 'active'), sync('issues', 'web', 'active', { source: 'github' } as Partial<ManagedSyncView>))).toBeUndefined()
    expect(mirrorOf({ syncs: null }, 'web')).toBeUndefined()
  })

  it('is asked for from the page, waits on its Slack channel, runs once accepted there, and stops', async () => {
    const { page, team, api, mirror } = await load('vercel')
    await page.loadSyncs()
    expect(page.getState().syncs).toEqual([])
    expect(page.runsSyncs()).toBe(true)

    // A channel nothing was posted in yet is made first: a sync makes none.
    await page.mirror('web', '#acme-web')
    expect((await team.channels()).channels.map((channel) => channel.path)).toContain('web')
    const asked = mirror('web')!
    expect(asked).toMatchObject({ channel: 'web', source: 'slack', state: 'pending', slack: { name: 'acme-web' } })
    expect((await team.syncs()).map((kept) => [kept.id, kept.state])).toEqual([[asked.id, 'pending']])

    // Accepted in Slack: nothing in the feed says so, and the page's next read of the syncs does.
    const kept = api.managedSyncs.get(asked.id)!
    kept.state = 'active'
    delete kept.reason
    await page.loadSyncs()
    expect(mirror('web')).toMatchObject({ id: asked.id, state: 'active' })

    await page.unmirror(asked.id)
    expect(mirror('web')).toBeUndefined()
    expect((await team.syncs()).filter((left) => left.state !== 'paused')).toEqual([])
  })

  it('stays stopped, and stays asked for, when a read of the syncs from before answers after', async () => {
    const { page, team, mirror } = await load('vercel')
    await page.mirror('web', '#acme-web')
    await page.loadSyncs()
    const asked = mirror('web')!
    /** The board's next answer to a read of the syncs, held until `answer` is called: what it says is from when it was asked. */
    const real = team.syncs.bind(team)
    const hold = () => {
      let answer!: () => void
      const held = new Promise<void>((resolve) => (answer = resolve))
      read.mockImplementationOnce(async () => {
        const then = await real()
        await held
        return then
      })
      return answer
    }
    const read = vi.spyOn(team, 'syncs')

    // Read while the mirror waits, answered once it was taken back: the page doesn't bring it back.
    let answer = hold()
    let reading = page.loadSyncs()
    await page.unmirror(asked.id)
    expect(mirror('web')).toBeUndefined()
    answer()
    await reading
    expect(mirror('web')).toBeUndefined()

    // Read while there's none, answered once one was asked for: the page doesn't lose it.
    answer = hold()
    reading = page.loadSyncs()
    await page.mirror('web', '#acme-web')
    expect(mirror('web')).toMatchObject({ state: 'pending' })
    answer()
    await reading
    expect(mirror('web')).toMatchObject({ state: 'pending' })
  })

  it("is asked for from a terminal where the page writes as a project: the board takes no mirror from one, though it says a project may sync", () => {
    expect(asksMirrors({ principal: 'vercel:user:u_ada' })).toBe(true)
    expect(asksMirrors({ principal: 'local:user:ada' })).toBe(true)
    expect(asksMirrors({ principal: 'vercel:project:prj_factory:production' })).toBe(false)
    // The command names the board the page shows, as the board says it, and the Slack channel as it's typed, with or without its mark.
    const acme = { team_id: 'team_acme', name: 'General' }
    expect(mirrorCommands(acme, 'web', '#acme-web')).toEqual(['npx @vercel/board sync web slack/vercel:#acme-web --scope team_acme --name General'])
    expect(mirrorCommands(acme, 'teams/web', ' acme-web ')).toEqual(['npx @vercel/board sync teams/web slack/vercel:#acme-web --scope team_acme --name General'])
    // A sync makes no channel: one nothing was posted in yet is made first.
    expect(mirrorCommands(acme, 'web', '#acme-web', false)).toEqual(['npx @vercel/board channels create web --scope team_acme --name General', 'npx @vercel/board sync web slack/vercel:#acme-web --scope team_acme --name General'])
    // Nothing typed yet: where the name goes. A name a shell would split is one word.
    expect(mirrorCommands({ team_id: 'team_acme', name: "Ada's board" }, 'web', '')).toEqual(["npx @vercel/board sync web slack/vercel:#<slack-channel> --scope team_acme --name 'Ada'\\''s board'"])
    // A board with no team or name of its own is the one a terminal is on already.
    expect(mirrorCommands({ team_id: null }, 'web', '#acme-web')).toEqual(['npx @vercel/board sync web slack/vercel:#acme-web'])
  })

  it('is never offered on a board that runs no syncs itself, which is asked once', async () => {
    const { page, team, mirror } = await load('local')
    const read = vi.spyOn(team, 'syncs')
    await page.loadSyncs()
    await page.loadSyncs()
    expect(read).toHaveBeenCalledTimes(1)
    expect(page.runsSyncs()).toBe(false)
    expect(page.getState().syncs).toBeNull()
    expect(mirror('web')).toBeUndefined()
  })
})
