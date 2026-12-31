import { describe, expect, it } from 'vitest'
import { board } from '../src/server/index.ts'
import { vercel } from '../src/backend-vercel/index.default.ts'
import { as, fakeMessageboard } from './messageboard.ts'

const API = 'http://localhost'
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** A handle on the fake's board through vercel(), as `principal`. */
const handleOn = (api: ReturnType<typeof fakeMessageboard>, principal = 'user:u_jb') =>
  board({ backend: vercel({ team: 'team_test', api: API, fetch: as(api, principal), files: api.files }) })

/** A fetch that delays single-message reads and counts how many run at once. */
function parallelTracker(api: ReturnType<typeof fakeMessageboard>, delay = 10) {
  const inner = as(api, 'user:u_jb')
  let active = 0
  let most = 0
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input))
    const reads = (init?.method ?? 'GET') === 'GET' && /\/messages\/msg_[^/]+$/.test(url.pathname)
    if (reads) {
      active++
      most = Math.max(most, active)
    }
    try {
      if (reads) await sleep(delay)
      return await inner(input, init)
    } finally {
      if (reads) active--
    }
  }) as typeof globalThis.fetch
  return { fetch, most: () => most, reset: () => (most = 0) }
}

describe('vercel() reads a page of events', () => {
  it('reads the threads of a label-filtered channel feed together, keeping the feed order', async () => {
    const api = fakeMessageboard()
    const tracker = parallelTracker(api)
    const team = board({ backend: vercel({ team: 'team_test', api: API, fetch: tracker.fetch, files: api.files }) })
    await team.post('dev', { text: 'anchor' })
    const { cursor } = await team.channel('dev').messages({ limit: 1 })
    const first = await team.post('dev', { text: 'first bug', labels: { kind: 'bug' } })
    const second = await team.post('dev', { text: 'second bug', labels: { kind: 'bug' } })
    for (let n = 0; n < 10; n++) await team.post('dev', { text: `quiet ${n}` })
    tracker.reset()
    const page = await team.poll({ channel: 'dev', after: cursor, label: { kind: 'bug' }, wait: 0 })
    expect(page.events.map((event) => event.message?.id)).toEqual([first.id, second.id])
    expect(tracker.most()).toBeGreaterThan(1)
  })

  it('makes at most eight per-event reads at once, however many events a page has', async () => {
    const api = fakeMessageboard()
    const tracker = parallelTracker(api)
    const team = board({ backend: vercel({ team: 'team_test', api: API, fetch: tracker.fetch, files: api.files }) })
    await team.post('dev', { text: 'anchor' })
    const { cursor } = await team.channel('dev').messages({ limit: 1 })
    const made = []
    for (let n = 0; n < 20; n++) made.push(await team.post('dev', { text: `bug ${n}`, labels: { kind: 'bug' } }))
    tracker.reset()
    const page = await team.poll({ channel: 'dev', after: cursor, label: { kind: 'bug' }, wait: 0 })
    expect(page.events.map((event) => event.message?.id)).toEqual(made.map((message) => message.id))
    expect(tracker.most()).toBeGreaterThan(1)
    expect(tracker.most()).toBeLessThanOrEqual(8)
  })

  it('reads the threads of the newest events (last) together, keeping the feed order', async () => {
    const api = fakeMessageboard({ feedLast: true })
    const tracker = parallelTracker(api)
    const team = board({ backend: vercel({ team: 'team_test', api: API, fetch: tracker.fetch, files: api.files }) })
    const first = await team.post('dev', { text: 'first bug', labels: { kind: 'bug' } })
    for (let n = 0; n < 6; n++) await team.post('dev', { text: `quiet ${n}` })
    const second = await team.post('dev', { text: 'second bug', labels: { kind: 'bug' } })
    tracker.reset()
    const page = await team.poll({ channel: 'dev', label: { kind: 'bug' }, last: 8 })
    expect(page.events.map((event) => event.message?.id)).toEqual([first.id, second.id])
    expect(tracker.most()).toBeGreaterThan(1)
  })

  it('reads the threads of a board-feed read together, keeping the feed order', async () => {
    const api = fakeMessageboard({ boardFeed: true, feedLast: true, inlineActors: true })
    const tracker = parallelTracker(api)
    const team = board({ backend: vercel({ team: 'team_test', api: API, fetch: tracker.fetch, files: api.files }) })
    await team.post('dev', { text: 'anchor' })
    const { cursor } = await team.poll({ wait: 0 })
    const first = await team.post('dev', { text: 'first bug', labels: { kind: 'bug' } })
    for (let n = 0; n < 6; n++) await team.post('dev', { text: `quiet ${n}` })
    const second = await team.post('dev/web', { text: 'second bug', labels: { kind: 'bug' } })
    tracker.reset()
    const page = await team.poll({ label: { kind: 'bug' }, after: cursor, wait: 0 })
    expect(page.events.map((event) => event.message?.id)).toEqual([first.id, second.id])
    expect(tracker.most()).toBeGreaterThan(1)
  })
})

describe("vercel() asks for a page's channels and message ends together", () => {
  /** A fetch that delays channel and message reads, counting those that run side by side. */
  function overlapTracker(api: ReturnType<typeof fakeMessageboard>, delay = 10) {
    const inner = as(api, 'user:u_jb')
    let channelActive = 0
    let messageActive = 0
    let overlapped = 0
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input))
      const method = init?.method ?? 'GET'
      const channel = method === 'GET' && /\/channels(\/[^/]+)?$/.test(url.pathname)
      const message = method === 'GET' && /\/messages\/msg_[^/]+$/.test(url.pathname)
      if (channel) channelActive++
      if (message) messageActive++
      if ((channel && messageActive > 0) || (message && channelActive > 0)) overlapped++
      try {
        if (channel || message) await sleep(delay)
        return await inner(input, init)
      } finally {
        if (channel) channelActive--
        if (message) messageActive--
      }
    }) as typeof globalThis.fetch
    return { fetch, overlapped: () => overlapped }
  }

  it("asks for a task's channel and its latest reply at the same time on a cold handle", async () => {
    const api = fakeMessageboard()
    const tracker = overlapTracker(api)
    const seed = handleOn(api)
    const made = await seed.tasks.createMany('tasks', Array.from({ length: 6 }, (_, n) => ({ text: `task ${n}` })), { id: 'vercel-parallel' })
    for (const task of made.slice(0, 3)) await seed.reply(task.id, { text: 'a reply' })
    const fresh = board({ backend: vercel({ team: 'team_test', api: API, fetch: tracker.fetch, files: api.files }) })
    const page = await fresh.tasks.list({ channel: 'tasks' })
    expect(page.tasks.map((task) => [task.message.text, (task.last as { text: string } | null)?.text ?? null])).toEqual(
      Array.from({ length: 6 }, (_, n) => [`task ${n}`, n < 3 ? 'a reply' : null]),
    )
    expect(tracker.overlapped()).toBeGreaterThan(0)
  })

  it("asks for an inbox item's channel and its thread's ends at the same time on a cold handle", async () => {
    const api = fakeMessageboard()
    const tracker = overlapTracker(api)
    const ada = handleOn(api, 'user:u_ada')
    const root = await ada.post('dev', { text: 'new empty states' })
    await ada.reply(root.id, { text: 'mock attached' })
    const seeder = handleOn(api, 'user:u_jb')
    await seeder.inbox.add(root.id)
    // An API that lists inbox items without their threads' messages: each end is read apart, by reference.
    const inner = tracker.fetch
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input))
      const response = await inner(input, init)
      if ((init?.method ?? 'GET') !== 'GET' || !url.pathname.endsWith('/me/inbox')) return response
      const body = (await response.json()) as { items: { thread: { rootMessage?: unknown; latestMessage?: unknown } }[] }
      for (const item of body.items) {
        delete item.thread.rootMessage
        delete item.thread.latestMessage
      }
      return Response.json(body, { status: response.status, headers: response.headers })
    }) as typeof globalThis.fetch
    const fresh = board({ backend: vercel({ team: 'team_test', api: API, fetch, files: api.files }) })
    const page = await fresh.inbox.items()
    expect(page.items.map((item) => [item.first.channel, item.first.text, item.last.text])).toEqual([['dev', 'new empty states', 'mock attached']])
    expect(tracker.overlapped()).toBeGreaterThan(0)
  })

  it('a list in flight across a rename does not pin the old name', async () => {
    const api = fakeMessageboard()
    const inner = as(api, 'user:u_jb')
    let hold = false
    let release = () => {}
    let started = () => {}
    const inFlight = new Promise<void>((r) => (started = r))
    const gate = new Promise<void>((r) => (release = r))
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input))
      const res = await inner(input, init)
      if (hold && (init?.method ?? 'GET') === 'GET' && url.pathname.endsWith('/channels') && !url.searchParams.has('name')) {
        hold = false
        started()
        await gate
      }
      return res
    }) as typeof globalThis.fetch
    const jb = board({ backend: vercel({ team: 'team_test', api: API, fetch, files: api.files }) })
    const root = await jb.post('dev', { text: 'q' })
    await jb.inbox.add(root.id)
    expect((await jb.inbox.items()).items[0]!.first.channel).toBe('dev')
    hold = true
    const listing = jb.poll({ wait: 0 })
    await Promise.race([inFlight, new Promise((_, no) => setTimeout(() => no(new Error('list not read')), 2000))])
    await jb.renameChannel('dev', 'dev2')
    release()
    await listing.catch(() => {})
    expect((await jb.inbox.items()).items[0]!.first.channel).toBe('dev2')
  })

  it('a create after another handle renamed a channel forgets the loaded list too', async () => {
    const api = fakeMessageboard()
    const ada = handleOn(api, 'user:u_ada')
    const root = await ada.post('dev', { text: 'question' })
    const seeder = handleOn(api, 'user:u_jb')
    await seeder.inbox.add(root.id)
    const inner = as(api, 'user:u_jb')
    // An API that won't show a channel by ID: names come from the list, which is indexed once loaded.
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input))
      if ((init?.method ?? 'GET') === 'GET' && /\/channels\/[^/]+$/.test(url.pathname))
        return Response.json({ error: { code: 'not_found', message: 'Channel not found.' } }, { status: 404 })
      return inner(input, init)
    }) as typeof globalThis.fetch
    const jb = board({ backend: vercel({ team: 'team_test', api: API, fetch, files: api.files }) })
    expect((await jb.inbox.items()).items[0]!.first.channel).toBe('dev')
    await ada.renameChannel('dev', 'dev2')
    await jb.createChannel('other')
    expect((await jb.inbox.items()).items[0]!.first.channel).toBe('dev2')
  })

  it('finds channels by their IDs from the list it loaded once, however many there are', async () => {
    const api = fakeMessageboard()
    const writer = handleOn(api, 'user:u_ada')
    for (let n = 0; n < 30; n++) await writer.post(`ch${n}`, { text: `in ch${n}` })
    const root = await writer.post('ch29', { text: 'last channel question' })
    const reply = await writer.reply(root.id, { text: 'answer' })
    const inner = as(api, 'user:u_jb')
    let lists = 0
    // An API that won't show a channel by its ID: every name comes from the list, which is read once and looked up in its index.
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input))
      if (/\/channels\/[^/]+$/.test(url.pathname)) return Response.json({ error: { code: 'not_found', message: 'Channel not found.' } }, { status: 404 })
      if (url.pathname.endsWith('/channels')) lists++
      return inner(input, init)
    }) as typeof globalThis.fetch
    const jb = board({ backend: vercel({ team: 'team_test', api: API, fetch, files: api.files }) })
    const seeder = handleOn(api, 'user:u_jb')
    await seeder.inbox.add(root.id)
    await seeder.inbox.add(reply.id)
    lists = 0
    const page = await jb.inbox.items()
    expect(page.items.map((item) => item.first.channel)).toEqual(['ch29', 'ch29'])
    expect(lists).toBeLessThanOrEqual(2)
  })
})
