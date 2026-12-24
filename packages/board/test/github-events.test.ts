import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { extractMentions } from '../src/contract/mentions.ts'
import { connector, githubEvents } from '../src/sync/connect.ts'
import { into, type SyncFn } from '../src/sync/fn.ts'
import { BOARD_URL, caller, personToken, PROJECT_ID, testBoard, testKeys, triggerToken, VERCEL_ISS } from './harness.ts'

// Vercel's issuer, as the network serves it: its discovery document and its keys. Nothing else is reachable,
// GitHub least of all: a read of it would fail the test.
const DISCOVERY = `${VERCEL_ISS}/.well-known/openid-configuration`
const KEYS = `${VERCEL_ISS}/.well-known/jwks`
beforeAll(() => {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input)
    if (url === DISCOVERY) return Response.json({ issuer: VERCEL_ISS, jwks_uri: KEYS })
    if (url === KEYS) return Response.json(testKeys)
    throw new Error(`nothing reads ${url}`)
  })
  // The deployment the board runs in: Connect forwards to one project and environment.
  vi.stubEnv('VERCEL_PROJECT_ID', PROJECT_ID)
  vi.stubEnv('VERCEL_ENV', 'production')
})
afterAll(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

type Message = { id: string; text: string; re: string | null; labels: Record<string, string>; author: { name: string } | null; deleted: boolean; origin: { context: string | null } | null }

async function setup(fn: SyncFn = into('prs')) {
  const board = testBoard({ sync: { github: connector('github/acme', fn, { read: githubEvents }) } })
  const call = caller(board.fetch, await personToken())
  let sent = 0
  /** A GitHub webhook as Connect forwards it: GitHub's body, Connect's token, and GitHub's own delivery ID and event name as what Connect names it with. */
  const forward = async (event: string, payload: unknown, id = `delivery-${++sent}`) =>
    board.fetch(new Request(`${BOARD_URL}/webhooks/github`, {
      method: 'POST',
      body: typeof payload === 'string' ? payload : JSON.stringify(payload),
      headers: { 'content-type': 'application/json', 'x-trigger-event-id': id, 'x-trigger-event-type': event, authorization: `Bearer ${await triggerToken('github/acme')}` },
    }))
  const read = async () => (await call('GET', '/messages?channel=prs')).body.messages as Message[]
  /** The channel once it holds `count` messages, oldest first. */
  const landed = async (count: number) => {
    await vi.waitFor(async () => expect(await read()).toHaveLength(count))
    return read()
  }
  return { forward, read, landed, call }
}

const ada = { login: 'ada', id: 42, type: 'User', avatar_url: 'https://avatars.example/ada' }
const grace = { login: 'grace', id: 43, type: 'User', avatar_url: 'https://avatars.example/grace' }
const web = { id: 9001, name: 'web', full_name: 'acme/web', owner: { login: 'acme' } }
const URL7 = 'https://github.com/acme/web/pull/7'

/** acme/web#7 as a `pull_request` webhook carries it. */
const pr = (more: Record<string, unknown> = {}) => ({
  number: 7, title: 'Cache the session', html_url: URL7, state: 'open', draft: false, merged: false, user: ada,
  head: { sha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678' }, labels: [{ name: 'bug' }], assignees: [grace], ...more,
})
/** acme/web#7 as a comment's webhook carries it: an issue, which names the PR it is. */
const prAsIssue = (more: Record<string, unknown> = {}) => ({
  number: 7, title: 'Cache the session', html_url: URL7, state: 'open', draft: false, user: ada,
  labels: [{ name: 'bug' }], assignees: [grace], pull_request: { merged_at: null }, ...more,
})
const opened = { action: 'opened', pull_request: pr(), repository: web, sender: ada }
const commented = (id: number, body: string, more: Record<string, unknown> = {}) =>
  ({ action: 'created', comment: { id, body, user: grace }, issue: prAsIssue(), repository: web, sender: grace, ...more })

it('opens a thread for a new PR: its number, title, and link, by whoever opened it, labeled with what it is', async () => {
  const { forward, landed } = await setup()
  expect((await forward('pull_request', opened)).status).toBe(200)
  const [root] = await landed(1)
  expect(root!.text).toBe(`PR #7: Cache the session\n${URL7}`)
  expect([root!.re, root!.author?.name]).toEqual([null, 'ada'])
  expect(root!.labels).toMatchObject({ pr: 'acme/web#7', state: 'open', head: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678', 'tag.bug': 'bug', 'assignee.grace': 'grace' })
})

it("lands a comment as a reply in its PR's thread, by whoever wrote it", async () => {
  const { forward, landed } = await setup()
  await forward('pull_request', opened)
  await forward('issue_comment', commented(501, 'Can we split this?'))
  const [root, reply] = await landed(2)
  expect([reply!.text, reply!.re, reply!.author?.name]).toEqual(['Can we split this?', root!.id, 'grace'])
})

it("opens the thread from a comment's own webhook for a PR the board hasn't seen, by whoever opened the PR", async () => {
  const { forward, landed } = await setup()
  // A draft, which only the comment's webhook says: nothing is read from GitHub.
  await forward('issue_comment', commented(501, 'Can we split this?', { issue: prAsIssue({ draft: true }) }))
  const [root, reply] = await landed(2)
  expect(root!.text).toBe(`PR #7: Cache the session\n${URL7}`)
  expect([root!.re, root!.author?.name]).toEqual([null, 'ada'])
  expect(root!.labels).toMatchObject({ pr: 'acme/web#7', state: 'draft', 'tag.bug': 'bug', 'assignee.grace': 'grace' })
  expect([reply!.text, reply!.re, reply!.author?.name]).toEqual(['Can we split this?', root!.id, 'grace'])
  // The next comment joins the thread the first one made.
  await forward('issue_comment', commented(502, 'Split in two.'))
  const [, , second] = await landed(3)
  expect([second!.text, second!.re]).toEqual(['Split in two.', root!.id])
})

it("says a merged PR's state on the root a later comment opens", async () => {
  const { forward, landed } = await setup()
  await forward('issue_comment', commented(501, 'Late to this.', { issue: prAsIssue({ state: 'closed', pull_request: { merged_at: '2026-01-05T10:00:00Z' } }) }))
  const [root] = await landed(2)
  expect(root!.labels).toMatchObject({ pr: 'acme/web#7', state: 'merged' })
})

it("keeps a draft PR's state when a comment comes, whose webhook says nothing of drafts", async () => {
  const { forward, landed, read } = await setup()
  await forward('pull_request', { ...opened, pull_request: pr({ draft: true }) })
  await landed(1)
  // A comment's issue has no `draft`: GitHub leaves it out.
  const { draft: _draft, ...issue } = prAsIssue()
  await forward('issue_comment', commented(501, 'Still on it?', { issue }))
  await landed(2)
  expect((await read())[0]!.labels).toMatchObject({ pr: 'acme/web#7', state: 'draft' })
})

it("opens the thread from a push for a PR the board hasn't seen, and leaves what a newer event said when an older push comes", async () => {
  const { forward, landed, read } = await setup()
  const time = (minute: number) => `2026-03-01T10:${String(minute).padStart(2, '0')}:00Z`
  // Pushed by grace, to ada's PR: the thread is ada's.
  const pushed = (sha: string, minute: number) => ({ action: 'synchronize', pull_request: pr({ draft: true, head: { sha }, updated_at: time(minute) }), repository: web, sender: grace })
  await forward('pull_request', pushed('b'.repeat(40), 5))
  const [root] = await landed(1)
  expect(root!.text).toBe(`PR #7: Cache the session\n${URL7}`)
  expect([root!.re, root!.author?.name]).toEqual([null, 'ada'])
  expect(root!.labels).toMatchObject({ pr: 'acme/web#7', state: 'draft', head: 'b'.repeat(40), 'tag.bug': 'bug' })
  // Pushed again at :10 and made ready at :20, and the push came last: the PR is ready, at that push.
  await forward('pull_request', { action: 'ready_for_review', pull_request: pr({ head: { sha: 'c'.repeat(40) }, updated_at: time(20) }), repository: web, sender: ada })
  await vi.waitFor(async () => expect((await read())[0]!.labels).toMatchObject({ state: 'open', head: 'c'.repeat(40) }))
  await forward('pull_request', pushed('c'.repeat(40), 10))
  await forward('issue_comment', commented(501, 'Ready.'))
  await landed(2)
  expect((await read())[0]!.labels).toMatchObject({ state: 'open', head: 'c'.repeat(40) })
})

it("opens the thread from a review for a PR the board hasn't seen, and moves no newer state on one it has", async () => {
  const { forward, landed, read } = await setup()
  const time = (minute: number) => `2026-03-01T10:${String(minute).padStart(2, '0')}:00Z`
  const reviewed = (minute: number) => ({ action: 'submitted', review: { state: 'approved', body: 'Ship it.', submitted_at: time(minute) }, pull_request: pr({ updated_at: time(minute) }), repository: web, sender: grace })
  await forward('pull_request_review', reviewed(5))
  const [root, review] = await landed(2)
  expect(root!.text).toBe(`PR #7: Cache the session\n${URL7}`)
  // The PR is ada's, whoever reviewed it: the root is hers, the review grace's.
  expect(root!.author?.name).toBe('ada')
  expect(root!.labels).toMatchObject({ pr: 'acme/web#7', state: 'open', review: 'approved', head: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678' })
  expect([review!.text, review!.re, review!.author?.name]).toEqual(['approved by grace\n\nShip it.', root!.id, 'grace'])
  // Changes requested at :10, closed at :20, and the review came last: its webhook still says open, and the PR stays closed.
  await forward('pull_request', { action: 'closed', pull_request: pr({ state: 'closed', merged: false, updated_at: time(20) }), repository: web, sender: ada })
  await landed(3)
  await forward('pull_request_review', { ...reviewed(10), review: { state: 'changes_requested', body: 'One more thing.', submitted_at: time(10) } })
  await landed(4)
  expect((await read())[0]!.labels).toMatchObject({ state: 'closed', review: 'changes_requested' })
})

it("opens the thread from a close for a PR the board hasn't seen, merged or not", async () => {
  const { forward, landed } = await setup()
  await forward('pull_request', { action: 'closed', pull_request: pr({ state: 'closed', merged: true }), repository: web, sender: grace })
  const [root, merge] = await landed(2)
  expect(root!.text).toBe(`PR #7: Cache the session\n${URL7}`)
  expect([root!.author?.name, root!.labels]).toMatchObject(['ada', { pr: 'acme/web#7', state: 'merged' }])
  expect([merge!.text, merge!.re, merge!.author?.name]).toEqual(['merged by grace', root!.id, 'grace'])
  await forward('pull_request', { action: 'closed', pull_request: pr({ number: 8, html_url: 'https://github.com/acme/web/pull/8', state: 'closed', merged: false }), repository: web, sender: grace })
  const [, , other, closed] = await landed(4)
  expect([other!.re, other!.author?.name, other!.labels.pr, other!.labels.state]).toEqual([null, 'ada', 'acme/web#8', 'closed'])
  expect([closed!.text, closed!.re, closed!.author?.name]).toEqual(['closed by grace', other!.id, 'grace'])
})

it('ends a draft thread merged when its PR is', async () => {
  const { forward, landed, read } = await setup()
  await forward('pull_request', { ...opened, pull_request: pr({ draft: true }) })
  await landed(1)
  await forward('pull_request', { action: 'closed', pull_request: pr({ draft: true, state: 'closed', merged: true }), repository: web, sender: ada })
  await landed(2)
  expect((await read())[0]!.labels.state).toBe('merged')
})

it('keeps a closed PR closed when a reopen from before the close comes after it', async () => {
  const { forward, landed, read } = await setup()
  const at = (minute: number) => `2026-03-01T10:${String(minute).padStart(2, '0')}:00Z`
  await forward('pull_request', { ...opened, pull_request: pr({ updated_at: at(0) }) })
  await landed(1)
  // Closed at :05 and reopened at :10, then merged at :20: GitHub sent them in order, and they came merge, then reopen.
  await forward('pull_request', { action: 'closed', pull_request: pr({ state: 'closed', merged: true, updated_at: at(20) }), repository: web, sender: ada })
  await landed(2)
  await forward('pull_request', { action: 'reopened', pull_request: pr({ updated_at: at(10) }), repository: web, sender: grace })
  await landed(3)
  expect((await read())[0]!.labels.state).toBe('merged')
  // A close that's newer still moves it, merged or not.
  await forward('pull_request', { action: 'reopened', pull_request: pr({ updated_at: at(30) }), repository: web, sender: grace })
  await vi.waitFor(async () => expect((await read())[0]!.labels.state).toBe('open'))
  await forward('pull_request', { action: 'closed', pull_request: pr({ state: 'closed', merged: false, updated_at: at(25) }), repository: web, sender: ada })
  await landed(5)
  expect((await read())[0]!.labels.state).toBe('open')
})

it('closes a PR when its close comes after a newer label change', async () => {
  const { forward, landed } = await setup()
  await forward('pull_request', { ...opened, pull_request: pr({ updated_at: at(0) }) })
  await landed(1)
  // Closed at :20, labeled at :30, and the label came first: its webhook says the PR is closed.
  const labeled = pr({ state: 'closed', merged: false, labels: [{ name: 'bug' }, { name: 'perf' }], updated_at: at(30) })
  await forward('pull_request', { action: 'labeled', pull_request: labeled, repository: web, sender: ada })
  await forward('pull_request', { action: 'closed', pull_request: pr({ state: 'closed', merged: false, updated_at: at(20) }), repository: web, sender: ada })
  const [root, reply] = await landed(2)
  expect(reply!.text).toBe('closed by ada')
  expect(root!.labels).toMatchObject({ state: 'closed', 'tag.perf': 'perf' })
})

it("renames a PR's root when its rename comes after a newer label change, and never to an older name", async () => {
  const { forward, landed, read } = await setup()
  await forward('pull_request', { ...opened, pull_request: pr({ updated_at: at(0) }) })
  await landed(1)
  const retitled = (title: string, minute: number) => ({ action: 'edited', changes: { title: { from: 'x' } }, pull_request: pr({ title, updated_at: at(minute) }), repository: web, sender: ada })
  // Renamed at :20, labeled at :30, and the label came first.
  await forward('pull_request', { action: 'labeled', pull_request: pr({ title: 'Cache sessions', labels: [{ name: 'perf' }], updated_at: at(30) }), repository: web, sender: ada })
  await vi.waitFor(async () => expect((await read())[0]!.labels['tag.perf']).toBe('perf'))
  await forward('pull_request', retitled('Cache sessions', 20))
  await vi.waitFor(async () => expect((await read())[0]!.text).toBe(`PR #7: Cache sessions\n${URL7}`))
  // Renamed again at :40 and at :35, which came last: the older name changes nothing.
  await forward('pull_request', retitled('Cache sessions in Redis', 40))
  await vi.waitFor(async () => expect((await read())[0]!.text).toBe(`PR #7: Cache sessions in Redis\n${URL7}`))
  await forward('pull_request', retitled('Cache sessions in memory', 35))
  await forward('issue_comment', commented(501, 'Thanks.'))
  await landed(2)
  expect((await read())[0]!.text).toBe(`PR #7: Cache sessions in Redis\n${URL7}`)
})

it("keeps the title a comment opened the thread with when an older rename comes after it", async () => {
  const { forward, landed, read } = await setup()
  const retitled = (title: string, minute: number) => ({ action: 'edited', changes: { title: { from: 'x' } }, pull_request: pr({ title, updated_at: at(minute) }), repository: web, sender: ada })
  // Renamed at :10 and commented on at :20: the comment came first, with the PR's title then.
  await forward('issue_comment', commented(501, 'Can we split this?', { issue: prAsIssue({ title: 'Cache sessions in Redis', updated_at: at(20) }) }))
  await landed(2)
  await forward('pull_request', retitled('Cache sessions', 10))
  await forward('issue_comment', commented(502, 'Done.'))
  await landed(3)
  expect((await read())[0]!.text).toBe(`PR #7: Cache sessions in Redis\n${URL7}`)
  // A rename after the comment still lands.
  await forward('pull_request', retitled('Cache sessions in memory', 30))
  await vi.waitFor(async () => expect((await read())[0]!.text).toBe(`PR #7: Cache sessions in memory\n${URL7}`))
})

it('moves a PR to draft and to its new head when those come after a newer comment', async () => {
  const { forward, landed, read } = await setup()
  await forward('pull_request', { ...opened, pull_request: pr({ updated_at: at(0) }) })
  await landed(1)
  // Pushed at :10, made a draft at :20, commented on at :30: the comment, which says nothing of either, came first.
  const head = { sha: 'b'.repeat(40) }
  const { draft: _draft, ...issue } = prAsIssue({ updated_at: at(30) })
  await forward('issue_comment', commented(501, 'Still on it?', { issue }))
  await landed(2)
  await forward('pull_request', { action: 'converted_to_draft', pull_request: pr({ draft: true, head, updated_at: at(20) }), repository: web, sender: ada })
  await forward('pull_request', { action: 'synchronize', pull_request: pr({ head, updated_at: at(10) }), repository: web, sender: ada })
  await forward('issue_comment', commented(502, 'Yes.'))
  await landed(3)
  expect((await read())[0]!.labels).toMatchObject({ state: 'draft', head: 'b'.repeat(40) })
})

it("keeps the newer review's verdict when an older one comes after it, however the PR changed since", async () => {
  const { forward, landed, read } = await setup()
  const reviewed = (state: string, submitted: string, updated: string) =>
    ({ action: 'submitted', review: { state, body: '', submitted_at: submitted }, pull_request: pr({ updated_at: updated }), repository: web, sender: grace })
  await forward('pull_request', { ...opened, pull_request: pr({ updated_at: '2026-03-01T10:00:00Z' }) })
  await forward('pull_request', { action: 'labeled', pull_request: pr({ labels: [{ name: 'bug' }, { name: 'perf' }], updated_at: '2026-03-01T10:30:00Z' }), repository: web, sender: ada })
  await vi.waitFor(async () => expect((await read())[0]!.labels['tag.perf']).toBe('perf'))
  await forward('pull_request_review', reviewed('changes_requested', '2026-03-01T10:10:00Z', '2026-03-01T10:10:00Z'))
  await landed(2)
  // The PR changed at :30, after the review: its verdict still lands, since no newer review said otherwise.
  expect((await read())[0]!.labels.review).toBe('changes_requested')
  await forward('pull_request_review', reviewed('approved', '2026-03-01T10:40:00Z', '2026-03-01T10:40:00Z'))
  await forward('pull_request_review', reviewed('changes_requested', '2026-03-01T10:20:00Z', '2026-03-01T10:20:00Z'))
  await landed(4)
  expect((await read())[0]!.labels.review).toBe('approved')
})

const linus = { login: 'linus', id: 44, type: 'User', avatar_url: 'https://avatars.example/linus' }

/** A review of acme/web#7 by `user`, as `pull_request_review` carries it: submitted, or dismissed by ada. */
const review = (action: 'submitted' | 'dismissed', id: number, user: typeof grace, state: string, submitted: string) => ({
  action,
  review: { id, user, state: action === 'dismissed' ? 'dismissed' : state, body: '', submitted_at: submitted },
  pull_request: pr({ updated_at: submitted }),
  repository: web,
  sender: action === 'dismissed' ? ada : user,
})
const at = (minute: number) => `2026-03-01T10:${String(minute).padStart(2, '0')}:00Z`

it("keeps another reviewer's verdict when an earlier review is dismissed, even one from the same second", async () => {
  const { forward, landed, read } = await setup()
  await forward('pull_request', { ...opened, pull_request: pr({ updated_at: at(0) }) })
  // GitHub's times go to the second: grace and linus approved in the same one, grace first.
  await forward('pull_request_review', review('submitted', 11, grace, 'approved', at(10)))
  await landed(2)
  await forward('pull_request_review', review('submitted', 12, linus, 'approved', at(10)))
  await vi.waitFor(async () => expect((await read())[0]!.labels['review.by']).toBe('linus'))
  await forward('pull_request_review', review('dismissed', 11, grace, 'approved', at(10)))
  // Wait for the dismissal to be handled, then read.
  await forward('issue_comment', commented(501, 'Thanks both.'))
  await landed(4)
  expect((await read())[0]!.labels).toMatchObject({ review: 'approved', 'review.by': 'linus', 'review.id': '12' })
})

it('takes back the verdict of the review that was dismissed', async () => {
  const { forward, landed, read } = await setup()
  await forward('pull_request', { ...opened, pull_request: pr({ updated_at: at(0) }) })
  await forward('pull_request_review', review('submitted', 11, grace, 'approved', at(10)))
  await vi.waitFor(async () => expect((await read())[0]!.labels.review).toBe('approved'))
  await forward('pull_request_review', review('dismissed', 11, grace, 'approved', at(10)))
  await vi.waitFor(async () => expect((await read())[0]!.labels.review).toBeUndefined())
  expect(Object.keys((await read())[0]!.labels).filter((key) => key === 'review.by' || key === 'review.id')).toEqual([])
  expect(await landed(2)).toHaveLength(2)
})

it('keeps only the latest verdict: dismissing it leaves none, not the one before', async () => {
  const { forward, landed, read } = await setup()
  await forward('pull_request', { ...opened, pull_request: pr({ updated_at: at(0) }) })
  await forward('pull_request_review', review('submitted', 11, grace, 'changes_requested', at(10)))
  await forward('pull_request_review', review('submitted', 12, linus, 'approved', at(20)))
  await vi.waitFor(async () => expect((await read())[0]!.labels['review.by']).toBe('linus'))
  await forward('pull_request_review', review('dismissed', 12, linus, 'approved', at(20)))
  await vi.waitFor(async () => expect((await read())[0]!.labels.review).toBeUndefined())
  // grace's change request, older than linus's approval, still changes nothing when it comes again.
  await forward('pull_request_review', review('submitted', 11, grace, 'changes_requested', at(10)))
  await landed(4)
  expect((await read())[0]!.labels.review).toBeUndefined()
})

it("keeps a review's verdict off when its dismissal came first", async () => {
  const { forward, landed, read } = await setup()
  await forward('pull_request', { ...opened, pull_request: pr({ updated_at: at(0) }) })
  await forward('pull_request_review', review('submitted', 12, linus, 'approved', at(5)))
  await vi.waitFor(async () => expect((await read())[0]!.labels['review.by']).toBe('linus'))
  // grace asked for changes at :10, then it was dismissed: the dismissal came first.
  await forward('pull_request_review', review('dismissed', 11, grace, 'changes_requested', at(10)))
  await forward('pull_request_review', review('submitted', 11, grace, 'changes_requested', at(10)))
  const [root, , late] = await landed(3)
  expect(late!.text).toBe('changes requested by grace')
  expect(root!.labels).toMatchObject({ review: 'approved', 'review.by': 'linus' })
})

it('lands no verdict from either of two reviews whose dismissals both came first', async () => {
  const { forward, landed, read } = await setup()
  await forward('pull_request', { ...opened, pull_request: pr({ updated_at: at(0) }) })
  await landed(1)
  // grace approved at :10 and linus at :20, both were dismissed, and the dismissals came first.
  await forward('pull_request_review', review('dismissed', 11, grace, 'approved', at(10)))
  await forward('pull_request_review', review('dismissed', 12, linus, 'approved', at(20)))
  await forward('pull_request_review', review('submitted', 11, grace, 'approved', at(10)))
  await landed(2)
  expect((await read())[0]!.labels.review).toBeUndefined()
  await forward('pull_request_review', review('submitted', 12, linus, 'approved', at(20)))
  await landed(3)
  expect((await read())[0]!.labels.review).toBeUndefined()
})

it("lands an approval that comes after a newer review with no verdict", async () => {
  const { forward, landed, read } = await setup()
  await forward('pull_request', { ...opened, pull_request: pr({ updated_at: at(0) }) })
  await landed(1)
  // grace approved at :10 and only commented at :20, and the comment came first.
  await forward('pull_request_review', { ...review('submitted', 12, grace, 'commented', at(20)), review: { id: 12, user: grace, state: 'commented', body: 'One nit.', submitted_at: at(20) } })
  await landed(2)
  await forward('pull_request_review', review('submitted', 11, grace, 'approved', at(10)))
  await landed(3)
  expect((await read())[0]!.labels).toMatchObject({ review: 'approved', 'review.by': 'grace', 'review.id': '11' })
})

it("opens the thread from a dismissal for a PR the board hasn't seen, and lands no verdict from the review after it", async () => {
  const { forward, landed, read } = await setup()
  await forward('pull_request_review', review('dismissed', 11, grace, 'approved', at(10)))
  const [root] = await landed(1)
  expect([root!.text, root!.author?.name]).toEqual([`PR #7: Cache the session\n${URL7}`, 'ada'])
  expect(root!.labels).toMatchObject({ pr: 'acme/web#7', state: 'open' })
  await forward('pull_request_review', review('submitted', 11, grace, 'approved', at(10)))
  await landed(2)
  expect((await read())[0]!.labels.review).toBeUndefined()
})

it("keeps a comment's newer text when two of its edits come in reverse, after its PR changed", async () => {
  const { forward, landed, read } = await setup()
  const comment = (body: string, updated: string) => ({ id: 501, body, user: grace, updated_at: updated })
  await forward('pull_request', { ...opened, pull_request: pr({ updated_at: '2026-03-01T10:00:00Z' }) })
  await forward('issue_comment', commented(501, 'Can we split this?', { comment: comment('Can we split this?', '2026-03-01T10:01:00Z') }))
  const [, reply] = await landed(2)
  // Closed at :30, after both edits: neither is older than anything said of the comment itself.
  await forward('pull_request', { action: 'closed', pull_request: pr({ state: 'closed', updated_at: '2026-03-01T10:30:00Z' }), repository: web, sender: ada })
  await landed(3)
  await forward('issue_comment', { ...commented(501, ''), action: 'edited', comment: comment('Can we split this in three?', '2026-03-01T10:20:00Z') })
  await vi.waitFor(async () => expect((await read()).find(({ id }) => id === reply!.id)?.text).toBe('Can we split this in three?'))
  await forward('issue_comment', { ...commented(501, ''), action: 'edited', comment: comment('Can we split this in two?', '2026-03-01T10:10:00Z') })
  // The older edit came last, and changed nothing: wait for its delivery to be handled, then read.
  await forward('issue_comment', commented(502, 'Done.', { comment: { id: 502, body: 'Done.', user: grace, updated_at: '2026-03-01T10:31:00Z' } }))
  await landed(4)
  expect((await read()).find(({ id }) => id === reply!.id)?.text).toBe('Can we split this in three?')
})

it('takes off a label its sync function unsets, whatever the event says of it', async () => {
  // A sync function that, once asked, keeps `state` off the roots of what it imports about a PR itself.
  let unset: string[] = []
  const { forward, landed, read } = await setup(async (sync) => {
    if (sync.direction === 'in') await sync.import('prs', sync.event.kind === 'lifecycle' ? { unset } : {})
  })
  await forward('pull_request', { ...opened, pull_request: pr({ updated_at: at(0) }) })
  await landed(1)
  expect((await read())[0]!.labels.state).toBe('open')
  unset = ['state']
  await forward('pull_request', { action: 'synchronize', pull_request: pr({ head: { sha: 'b'.repeat(40) }, updated_at: at(5) }), repository: web, sender: ada })
  await vi.waitFor(async () => expect((await read())[0]!.labels.head).toBe('b'.repeat(40)))
  expect((await read())[0]!.labels.state).toBeUndefined()
  // Back on, then off again for a comment, whose webhook says where the PR stands only in passing.
  unset = []
  await forward('pull_request', { action: 'synchronize', pull_request: pr({ head: { sha: 'c'.repeat(40) }, updated_at: at(10) }), repository: web, sender: ada })
  await vi.waitFor(async () => expect((await read())[0]!.labels.state).toBe('open'))
  unset = ['state']
  await forward('issue_comment', commented(501, 'Can we split this?'))
  await landed(2)
  expect((await read())[0]!.labels.state).toBeUndefined()
})

it("lands a comment's edit that comes before the comment, once, with the edited text", async () => {
  const { forward, landed, read } = await setup()
  await forward('pull_request', opened)
  await landed(1)
  const comment = (body: string, updated: string) => ({ id: 501, body, user: grace, updated_at: updated })
  // Written at :01 and edited at :10, and the edit came first.
  await forward('issue_comment', { ...commented(501, ''), action: 'edited', comment: comment('Can we split this in two?', at(10)) })
  await forward('issue_comment', commented(501, '', { comment: comment('Can we split this?', at(1)) }))
  await forward('issue_comment', commented(502, 'Done.'))
  const [root, reply, done] = await landed(3)
  expect([reply!.text, reply!.re, reply!.author?.name, reply!.deleted]).toEqual(['Can we split this in two?', root!.id, 'grace', false])
  expect(done!.text).toBe('Done.')
  // An edit older than the one it shows changes nothing, here too.
  await forward('issue_comment', { ...commented(501, ''), action: 'edited', comment: comment('Can we split this in three?', at(5)) })
  await forward('issue_comment', commented(503, 'Thanks.'))
  await landed(4)
  expect((await read())[1]!.text).toBe('Can we split this in two?')
})

/** A comment on acme/web#7 by grace as `name`'s webhook carries it: on the PR as an issue, or on a line of its code. */
const commentOn = (name: string, action: string, id: number, body: string, updated: string) =>
  name === 'issue_comment'
    ? { action, comment: { id, body, user: grace, updated_at: updated }, issue: prAsIssue(), repository: web, sender: grace }
    : { action, comment: { id, body, user: grace, path: 'src/auth.ts', line: 42, updated_at: updated }, pull_request: pr(), repository: web, sender: grace }
const COMMENTS = [['issue_comment', null], ['pull_request_review_comment', 'src/auth.ts:42']] as const

it.each(COMMENTS)('lands no %s whose delete came before it, and leaves nothing of it in the thread', async (name) => {
  const { forward, landed, read } = await setup()
  await forward('pull_request', opened)
  await landed(1)
  await forward(name, commentOn(name, 'deleted', 501, 'Can we split this?', at(1)))
  await forward(name, commentOn(name, 'created', 501, 'Can we split this?', at(1)))
  await forward(name, commentOn(name, 'created', 502, 'Done.', at(2)))
  await vi.waitFor(async () => expect((await read()).some(({ text }) => text === 'Done.')).toBe(true))
  // No deleted message either: a board refuses one with no text, and would show it.
  expect((await read()).map(({ text, re, deleted }) => [text, re === null, deleted])).toEqual([[`PR #7: Cache the session\n${URL7}`, true, false], ['Done.', false, false]])
})

it.each(COMMENTS)("lands a %s's edit that comes before the comment and every other event of its PR, in one thread, with the edited text", async (name, context) => {
  const { forward, landed, read } = await setup()
  // Written at :01 and edited at :10, and the edit came first: the board has nothing of the PR yet.
  await forward(name, commentOn(name, 'edited', 501, 'Can we split this in two?', at(10)))
  await forward(name, commentOn(name, 'created', 501, 'Can we split this?', at(1)))
  // Pushed at :20: the PR's own event, which comes last, is in the same thread.
  await forward('pull_request', { action: 'synchronize', pull_request: pr({ head: { sha: 'b'.repeat(40) }, updated_at: at(20) }), repository: web, sender: ada })
  await vi.waitFor(async () => expect((await read())[0]!.labels.head).toBe('b'.repeat(40)))
  await forward(name, commentOn(name, 'created', 502, 'Done.', at(21)))
  const [root, reply, done] = await landed(3)
  expect([root!.text, root!.re, root!.author?.name]).toEqual([`PR #7: Cache the session\n${URL7}`, null, 'ada'])
  expect([reply!.text, reply!.re, reply!.author?.name, reply!.deleted, reply!.origin?.context]).toEqual(['Can we split this in two?', root!.id, 'grace', false, context])
  expect([done!.text, done!.re]).toEqual(['Done.', root!.id])
  expect((await read()).some(({ text }) => text === 'Can we split this?')).toBe(false)
})

it.each(COMMENTS)('lands no %s whose delete came before it and every other event of its PR, in a thread with nothing of it', async (name) => {
  const { forward, read } = await setup()
  await forward(name, commentOn(name, 'deleted', 501, 'Can we split this?', at(1)))
  await forward(name, commentOn(name, 'created', 501, 'Can we split this?', at(1)))
  // The PR opened before the sync came, and closes now: the close comes last, into the same thread.
  await forward('pull_request', { action: 'closed', pull_request: pr({ state: 'closed', merged: true, updated_at: at(20) }), repository: web, sender: ada })
  await vi.waitFor(async () => expect((await read()).some(({ text }) => text === 'merged by ada')).toBe(true))
  const messages = await read()
  // The root and the close: no deleted reply.
  expect(messages.map(({ text, re, deleted }) => [text, re === null, deleted])).toEqual([[`PR #7: Cache the session\n${URL7}`, true, false], ['merged by ada', false, false]])
  expect(messages[0]!.labels).toMatchObject({ pr: 'acme/web#7', state: 'merged' })
  expect(messages[1]!.re).toBe(messages[0]!.id)
})

/** acme/web#7's channel once `marker` landed, so every delivery before it was handled: the root and what else landed. */
const deliveredUpTo = async (read: () => Promise<Message[]>, marker: string) => {
  await vi.waitFor(async () => expect((await read()).some(({ text }) => text === marker)).toBe(true))
  return (await read()).map(({ text, re, deleted }) => [text, re === null, deleted])
}

it.each(COMMENTS)('lands no %s whose delete came before an edit of it and the comment itself, in a thread that has its PR', async (name) => {
  const { forward, landed, read } = await setup()
  await forward('pull_request', opened)
  await landed(1)
  // Written at :01, edited at :02, deleted at :03, and they came newest first.
  await forward(name, commentOn(name, 'deleted', 501, 'Can we split this in two?', at(3)))
  await forward(name, commentOn(name, 'edited', 501, 'Can we split this in two?', at(2)))
  await forward(name, commentOn(name, 'created', 501, 'Can we split this?', at(1)))
  await forward(name, commentOn(name, 'created', 502, 'Done.', at(4)))
  expect(await deliveredUpTo(read, 'Done.')).toEqual([[`PR #7: Cache the session\n${URL7}`, true, false], ['Done.', false, false]])
})

it.each(COMMENTS)('lands no %s whose delete came before an edit of it, the comment, and every other event of its PR', async (name) => {
  const { forward, read } = await setup()
  await forward(name, commentOn(name, 'deleted', 501, 'Can we split this in two?', at(3)))
  await forward(name, commentOn(name, 'edited', 501, 'Can we split this in two?', at(2)))
  await forward(name, commentOn(name, 'created', 501, 'Can we split this?', at(1)))
  await forward(name, commentOn(name, 'created', 502, 'Done.', at(4)))
  expect(await deliveredUpTo(read, 'Done.')).toEqual([[`PR #7: Cache the session\n${URL7}`, true, false], ['Done.', false, false]])
})

it.each(COMMENTS)('lands no %s whose delete came first when its edit comes after the comment', async (name) => {
  const { forward, landed, read } = await setup()
  await forward('pull_request', opened)
  await landed(1)
  // Deleted at :03 and came first, then the comment from :01, then its edit from :02.
  await forward(name, commentOn(name, 'deleted', 501, 'Can we split this in two?', at(3)))
  await forward(name, commentOn(name, 'created', 501, 'Can we split this?', at(1)))
  await forward(name, commentOn(name, 'edited', 501, 'Can we split this in two?', at(2)))
  await forward(name, commentOn(name, 'created', 502, 'Done.', at(4)))
  expect(await deliveredUpTo(read, 'Done.')).toEqual([[`PR #7: Cache the session\n${URL7}`, true, false], ['Done.', false, false]])
})

it.each(COMMENTS)('lands nothing from a late edit of a %s already deleted, and the thread goes on', async (name) => {
  const { forward, landed, read } = await setup()
  await forward('pull_request', opened)
  await landed(1)
  // Written at :01, edited at :02, deleted at :03, and the edit came last.
  await forward(name, commentOn(name, 'created', 501, 'Can we split this?', at(1)))
  await landed(2)
  await forward(name, commentOn(name, 'deleted', 501, 'Can we split this in two?', at(3)))
  await vi.waitFor(async () => expect((await read()).some(({ deleted }) => deleted)).toBe(true))
  await forward(name, commentOn(name, 'edited', 501, 'Can we split this in two?', at(2)))
  await forward(name, commentOn(name, 'created', 502, 'Done.', at(4)))
  expect(await deliveredUpTo(read, 'Done.')).toEqual([[`PR #7: Cache the session\n${URL7}`, true, false], ['', false, true], ['Done.', false, false]])
})

it("lands a comment's early edit as the comment would when its sync function lands no PR's root", async () => {
  // A sync function that lands comments alone: a comment with no root is a root itself.
  const { forward, landed, read } = await setup(async (sync) => {
    if (sync.direction === 'in' && sync.event.kind !== 'lifecycle') await sync.import('prs')
  })
  await forward('issue_comment', commentOn('issue_comment', 'edited', 501, 'Can we split this in two?', at(10)))
  await forward('issue_comment', commentOn('issue_comment', 'created', 501, 'Can we split this?', at(1)))
  await forward('issue_comment', commentOn('issue_comment', 'created', 502, 'Done.', at(11)))
  const [first, done] = await landed(2)
  expect([first!.text, first!.re, first!.author?.name]).toEqual(['Can we split this in two?', null, 'grace'])
  expect([done!.text, done!.re]).toEqual(['Done.', first!.id])
  expect((await read()).some(({ text }) => text === 'Can we split this?')).toBe(false)
})

it("lands a comment whose delete came first when its sync function lands no root and GitHub's has none, and the thread goes on", async () => {
  // Nothing on the board can say the comment is gone, and no board takes an empty message: it lands, and so does the next.
  const { forward, landed } = await setup(async (sync) => {
    if (sync.direction === 'in' && sync.event.kind !== 'lifecycle') await sync.import('prs')
  })
  await forward('issue_comment', commentOn('issue_comment', 'deleted', 501, 'Can we split this?', at(1)))
  await forward('issue_comment', commentOn('issue_comment', 'created', 501, 'Can we split this?', at(1)))
  await forward('issue_comment', commentOn('issue_comment', 'created', 502, 'Done.', at(11)))
  const [first, done] = await landed(2)
  expect([first!.text, first!.re, first!.deleted]).toEqual(['Can we split this?', null, false])
  expect([done!.text, done!.re, done!.deleted]).toEqual(['Done.', first!.id, false])
})

it("lands a PR's title, a comment, and a review as text that mentions no one on the board", async () => {
  const { forward, landed, call } = await setup()
  const me = (await call('GET', '/me')).body.actor as string
  const title = 'Cache the session for @some-team/some-agent'
  await forward('pull_request', { ...opened, pull_request: pr({ title }) })
  await forward('issue_comment', commented(501, `@some-team/some-agent can you look? cc @[${me}], see \`@some-team/some-agent\``))
  await forward('pull_request_review', { action: 'submitted', review: { state: 'commented', body: '@some-team/some-agent ship it' }, pull_request: pr({ title }), repository: web, sender: grace })
  const messages = await landed(3)
  // Each reads as GitHub wrote it, and code keeps its text byte for byte.
  expect(messages.map((message) => message.text.replaceAll('\u2060', ''))).toEqual([
    `PR #7: ${title}\n${URL7}`,
    `@some-team/some-agent can you look? cc @[${me}], see \`@some-team/some-agent\``,
    '@some-team/some-agent ship it',
  ])
  expect(messages[1]!.text).toContain('`@some-team/some-agent`')
  // Not a mention: no filter finds it, and nobody's inbox has it for one.
  expect((await call('GET', '/threads?channel=prs&mentions=@some-team/some-agent')).body.threads).toEqual([])
  expect((await call('GET', '/threads?channel=prs&mentions=me')).body.threads).toEqual([])
  const { items } = (await call('GET', '/me/inbox')).body as { items: { reasons: string[] }[] }
  expect(items.filter((item) => item.reasons.includes('mention'))).toEqual([])
})

it("lands a comment on a line of code as a reply in its PR's thread, with its file and line", async () => {
  const { forward, landed } = await setup()
  await forward('pull_request', opened)
  await forward('pull_request_review_comment', {
    action: 'created', comment: { id: 601, body: 'This leaks the token.', user: grace, path: 'src/auth.ts', line: 42 },
    pull_request: pr(), repository: web, sender: grace,
  })
  const [root, reply] = await landed(2)
  expect([reply!.text, reply!.re, reply!.author?.name]).toEqual(['This leaks the token.', root!.id, 'grace'])
  // Which line it is on is kept with it, also by an edit that came before its comment.
  expect(reply!.origin?.context).toBe('src/auth.ts:42')
  await forward('pull_request_review_comment', {
    action: 'edited', comment: { id: 602, body: 'This logs the token.', user: grace, path: 'src/auth.ts', line: 50, updated_at: at(10) },
    pull_request: pr(), repository: web, sender: grace,
  })
  const [, , edited] = await landed(3)
  expect([edited!.text, edited!.origin?.context]).toEqual(['This logs the token.', 'src/auth.ts:50'])
})

it("follows a comment's edit, and its delete", async () => {
  const { forward, landed, read } = await setup()
  await forward('pull_request', opened)
  await forward('issue_comment', commented(501, 'Can we split this?'))
  const [, reply] = await landed(2)
  await forward('issue_comment', { ...commented(501, 'Can we split this in two?'), action: 'edited' })
  await vi.waitFor(async () => expect((await read())[1]!.text).toBe('Can we split this in two?'))
  expect((await read())[1]!.deleted).toBe(false)
  await forward('issue_comment', { ...commented(501, 'Can we split this in two?'), action: 'deleted' })
  await vi.waitFor(async () => expect((await read()).find(({ id }) => id === reply!.id)?.deleted).toBe(true))
})

it('says a review and a merge as replies, by whoever did them, and moves the labels with them', async () => {
  const { forward, landed, read } = await setup()
  await forward('pull_request', opened)
  await forward('pull_request_review', { action: 'submitted', review: { state: 'approved', body: 'Ship it.' }, pull_request: pr(), repository: web, sender: grace })
  const [root, review] = await landed(2)
  expect([review!.text, review!.re, review!.author?.name]).toEqual(['approved by grace\n\nShip it.', root!.id, 'grace'])
  await forward('pull_request', { action: 'closed', pull_request: pr({ state: 'closed', merged: true }), repository: web, sender: ada })
  const [, , merge] = await landed(3)
  expect([merge!.text, merge!.re, merge!.author?.name]).toEqual(['merged by ada', root!.id, 'ada'])
  expect((await read())[0]!.labels).toMatchObject({ review: 'approved', state: 'merged' })
})

it('opens a thread for a new issue, beside the PRs', async () => {
  const { forward, landed } = await setup()
  await forward('pull_request', opened)
  await forward('issues', {
    action: 'opened', repository: web, sender: grace,
    issue: { number: 8, title: 'Login loops', html_url: 'https://github.com/acme/web/issues/8', state: 'open', user: grace, labels: [], assignees: [] },
  })
  const [, issue] = await landed(2)
  expect([issue!.text, issue!.re, issue!.author?.name]).toEqual(['Issue #8: Login loops\nhttps://github.com/acme/web/issues/8', null, 'grace'])
  expect(issue!.labels).toMatchObject({ issue: 'acme/web#8', state: 'open' })
})

it('keeps a PR in its thread when its repo is renamed, and gives a repo that takes the old name threads of its own', async () => {
  const { forward, landed } = await setup()
  await forward('pull_request', opened)
  const [root] = await landed(1)
  // The same repo under a new name: its ID says it is the same.
  await forward('issue_comment', commented(501, 'Still here.', { repository: { ...web, name: 'site', full_name: 'acme/site' } }))
  const [, reply] = await landed(2)
  expect(reply!.re).toBe(root!.id)
  // Another repo that took the old name, with a PR of the same number.
  await forward('issue_comment', commented(701, 'A different PR.', { repository: { ...web, id: 9002 } }))
  const [, , other, comment] = await landed(4)
  expect([other!.re, comment!.re]).toEqual([null, other!.id])
})

it("lands a failed workflow run as a reply on the PR it ran for, by GitHub Actions, and labels it", async () => {
  const { forward, landed, read } = await setup()
  await forward('pull_request', opened)
  await forward('workflow_run', {
    action: 'completed', repository: web, sender: ada,
    workflow_run: {
      name: 'check', path: '.github/workflows/check.yml', conclusion: 'failure', head_sha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
      html_url: 'https://github.com/acme/web/actions/runs/1', pull_requests: [{ number: 7, head: { sha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678' } }],
    },
  })
  const [root, reply] = await landed(2)
  expect([reply!.text, reply!.re, reply!.author?.name]).toEqual(['check failed on web#7 at a1b2c3d: https://github.com/acme/web/actions/runs/1', root!.id, 'github-actions[bot]'])
  expect((await read())[0]!.labels).toMatchObject({ 'ci.9001-7.check': 'failure' })
})

it("takes the last commit's CI results off when a newer event moves the PR's head before its push comes, and keeps the new commit's", async () => {
  const { forward, landed, read } = await setup()
  const [A, B] = ['a'.repeat(40), 'b'.repeat(40)]
  /** Workflow `file` finished on `sha`, the head of acme/web#7 then. */
  const ran = (file: string, conclusion: string, sha: string) => ({
    action: 'completed', repository: web, sender: ada,
    workflow_run: { name: file, path: `.github/workflows/${file}.yml`, conclusion, head_sha: sha, html_url: 'https://github.com/acme/web/actions/runs/1', pull_requests: [{ number: 7, head: { sha } }] },
  })
  await forward('pull_request', { ...opened, pull_request: pr({ head: { sha: A }, updated_at: at(0) }) })
  await forward('workflow_run', ran('build', 'failure', A))
  await landed(2)
  // Labeled at :05 at A, pushed B at :20, labeled again at :30. B's check failed and came first, then the
  // newer label, then the older ones.
  await forward('workflow_run', ran('check', 'failure', B))
  await landed(3)
  expect((await read())[0]!.labels).toMatchObject({ head: A, 'ci.9001-7.build': 'failure', 'ci.9001-7.check': 'failure' })
  await forward('pull_request', { action: 'labeled', pull_request: pr({ head: { sha: B }, labels: [{ name: 'bug' }, { name: 'perf' }], updated_at: at(30) }), repository: web, sender: ada })
  await vi.waitFor(async () => expect((await read())[0]!.labels.head).toBe(B))
  await forward('pull_request', { action: 'synchronize', pull_request: pr({ head: { sha: B }, updated_at: at(20) }), repository: web, sender: ada })
  await forward('pull_request', { action: 'labeled', pull_request: pr({ head: { sha: A }, updated_at: at(5) }), repository: web, sender: ada })
  await forward('issue_comment', commented(501, 'Fixing the check.'))
  await landed(4)
  const ci = Object.entries((await read())[0]!.labels).filter(([key]) => key.startsWith('ci.'))
  expect([(await read())[0]!.labels.head, ci]).toEqual([B, [['ci.9001-7.check', 'failure']]])
})

it("keeps a new commit's CI result that came before an older event at the last commit", async () => {
  const { forward, landed, read } = await setup()
  const [A, B] = ['a'.repeat(40), 'b'.repeat(40)]
  const ran = (file: string, conclusion: string, sha: string) => ({
    action: 'completed', repository: web, sender: ada,
    workflow_run: { name: file, path: `.github/workflows/${file}.yml`, conclusion, head_sha: sha, html_url: 'https://github.com/acme/web/actions/runs/1', pull_requests: [{ number: 7, head: { sha } }] },
  })
  await forward('pull_request', { ...opened, pull_request: pr({ head: { sha: A }, updated_at: at(0) }) })
  await landed(1)
  // Labeled at :05 at A, pushed B at :10, and B's check failed: the failure came first, then the label, then the push.
  await forward('workflow_run', ran('check', 'failure', B))
  await landed(2)
  await forward('pull_request', { action: 'labeled', pull_request: pr({ head: { sha: A }, labels: [{ name: 'bug' }, { name: 'perf' }], updated_at: at(5) }), repository: web, sender: ada })
  await vi.waitFor(async () => expect((await read())[0]!.labels['tag.perf']).toBe('perf'))
  expect((await read())[0]!.labels['ci.9001-7.check']).toBe('failure')
  await forward('pull_request', { action: 'synchronize', pull_request: pr({ head: { sha: B }, labels: [{ name: 'bug' }, { name: 'perf' }], updated_at: at(10) }), repository: web, sender: ada })
  await vi.waitFor(async () => expect((await read())[0]!.labels.head).toBe(B))
  expect((await read())[0]!.labels['ci.9001-7.check']).toBe('failure')
  // B's check passing takes it off.
  await forward('workflow_run', ran('check', 'success', B))
  await vi.waitFor(async () => expect(Object.keys((await read())[0]!.labels).filter((key) => key.startsWith('ci.'))).toEqual([]))
})

it.each([
  ['with no result of its own yet', []],
  ['after its own failure', [['check', 'failure']]],
] as const)("lands no CI result for the last commit that comes after the push, and the new commit's pass takes off what failed, %s", async (_, before) => {
  const { forward, landed, read } = await setup()
  const [A, B] = ['a'.repeat(40), 'b'.repeat(40)]
  const ran = (file: string, conclusion: string, sha: string) => ({
    action: 'completed', repository: web, sender: ada,
    workflow_run: { name: file, path: `.github/workflows/${file}.yml`, conclusion, head_sha: sha, html_url: 'https://github.com/acme/web/actions/runs/1', pull_requests: [{ number: 7, head: { sha } }] },
  })
  const ci = async () => Object.entries((await read())[0]!.labels).filter(([key]) => key.startsWith('ci.'))
  await forward('pull_request', { ...opened, pull_request: pr({ head: { sha: A }, updated_at: at(0) }) })
  await landed(1)
  // Pushed B at :10; A's check failed, and came after the push.
  await forward('pull_request', { action: 'synchronize', pull_request: pr({ head: { sha: B }, updated_at: at(10) }), repository: web, sender: ada })
  await vi.waitFor(async () => expect((await read())[0]!.labels.head).toBe(B))
  for (const [file, conclusion] of before) await forward('workflow_run', ran(file, conclusion, B))
  await landed(1 + before.length)
  await forward('workflow_run', ran('check', 'failure', A))
  await landed(2 + before.length)
  expect(await ci()).toEqual(before.map(([file, conclusion]) => [`ci.9001-7.${file}`, conclusion]))
  // B's check passing leaves no failure.
  await forward('workflow_run', ran('check', 'success', B))
  await forward('issue_comment', commented(501, 'Green now.'))
  await landed(3 + before.length)
  expect(await ci()).toEqual([])
})

it('takes an event about no PR or issue, and one whose body it cannot read, and lands nothing', async () => {
  const { forward, read, landed } = await setup()
  expect((await forward('push', { ref: 'refs/heads/main', repository: web, sender: ada })).status).toBe(200)
  expect((await forward('pull_request', { action: 'opened', repository: web, sender: ada })).status).toBe(200)
  expect((await forward('issue_comment', 'not a webhook')).status).toBe(200)
  // One that is a PR's lands, so the others were read and dropped, not lost on the way.
  await forward('pull_request', opened)
  await landed(1)
  expect(await read()).toHaveLength(1)
})

it.each([
  ['a mention inside another', (me: string) => `hey @[x:@[${me}] look`],
  ['a handle inside an exact mention', () => '@[(@some-team/some-agent'],
  ['a mention in code whose end is cut off', (me: string) => `\`\`\`\n@[${me}]\n${'x'.repeat(12_000)}\n\`\`\``],
  ['a mention a character the board drops hides', (me: string) => `@\u0000[${me}] look`],
])('lands a comment that mentions no one: %s', async (_, body) => {
  const { forward, landed, call } = await setup()
  const me = (await call('GET', '/me')).body.actor as string
  await forward('pull_request', opened)
  await forward('issue_comment', commented(501, body(me)))
  const [, comment] = await landed(2)
  expect(extractMentions(comment!.text)).toEqual([])
  const { items } = (await call('GET', '/me/inbox')).body as { items: { reasons: string[] }[] }
  expect(items.filter((item) => item.reasons.includes('mention'))).toEqual([])
})

it("closes a PR whose close never came when a later comment says it's merged, and an older event leaves it", async () => {
  const { forward, landed, read } = await setup()
  const state = async () => (await read())[0]!.labels.state
  const merged = prAsIssue({ state: 'closed', pull_request: { merged_at: at(20) }, updated_at: at(30) })
  await forward('pull_request', { ...opened, pull_request: pr({ updated_at: at(0) }) })
  await landed(1)
  await forward('issue_comment', commented(501, 'Nice.', { issue: merged }))
  await landed(2)
  expect(await state()).toBe('merged')
  // Labeled at :05, before the merge, and it comes last.
  await forward('pull_request', { action: 'labeled', pull_request: pr({ labels: [{ name: 'perf' }], updated_at: at(5) }), repository: web, sender: ada })
  await forward('issue_comment', commented(502, 'Shipped.', { issue: { ...merged, updated_at: at(31) } }))
  await landed(3)
  expect(await state()).toBe('merged')
  // A newer event still moves it, and then a comment from before that one doesn't.
  await forward('pull_request', { action: 'reopened', pull_request: pr({ updated_at: at(40) }), repository: web, sender: ada })
  await landed(4)
  expect(await state()).toBe('open')
  await forward('issue_comment', commented(503, 'Late.', { issue: { ...merged, updated_at: at(35) } }))
  await landed(5)
  expect(await state()).toBe('open')
})

it("keeps a merged PR merged when a comment opened its thread and an older event comes after", async () => {
  const { forward, landed, read } = await setup()
  await forward('issue_comment', commented(501, 'Nice.', { issue: prAsIssue({ state: 'closed', pull_request: { merged_at: at(20) }, updated_at: at(30) }) }))
  await landed(2)
  await forward('pull_request', { action: 'labeled', pull_request: pr({ updated_at: at(5) }), repository: web, sender: ada })
  await forward('issue_comment', commented(502, 'Again.', { issue: prAsIssue({ updated_at: at(6) }) }))
  await landed(3)
  expect((await read())[0]!.labels.state).toBe('merged')
})

it.each(['before', 'after'])("keeps no CI failure of a commit the PR was past before its push came, when the failure comes %s that push", async (when) => {
  const { forward, landed, read } = await setup()
  const [A, B, C] = ['a'.repeat(40), 'b'.repeat(40), 'c'.repeat(40)]
  const pushed = (sha: string, minute: number) => ({ action: 'synchronize', pull_request: pr({ head: { sha }, updated_at: at(minute) }), repository: web, sender: ada })
  const failed = {
    action: 'completed', repository: web, sender: ada,
    workflow_run: { name: 'check', path: '.github/workflows/check.yml', conclusion: 'failure', head_sha: B, html_url: 'https://github.com/acme/web/actions/runs/1', pull_requests: [{ number: 7, head: { sha: B } }] },
  }
  await forward('pull_request', { ...opened, pull_request: pr({ head: { sha: A }, updated_at: at(0) }) })
  await landed(1)
  // Pushed B at :10 and C at :20, and C's push came first.
  await forward('pull_request', pushed(C, 20))
  await vi.waitFor(async () => expect((await read())[0]!.labels.head).toBe(C))
  if (when === 'before') await forward('workflow_run', failed)
  await forward('pull_request', pushed(B, 10))
  if (when === 'after') await forward('workflow_run', failed)
  await forward('issue_comment', commented(501, 'Done?'))
  await landed(3)
  const { labels } = (await read())[0]!
  expect([labels.head, Object.keys(labels).filter((key) => key.startsWith('ci.'))]).toEqual([C, []])
})

it("lets no one but the sync change the records it tells a late event by, and leaves other labels anyone's", async () => {
  const { forward, landed, read, call } = await setup()
  await forward('pull_request', { ...opened, pull_request: pr({ updated_at: at(0) }) })
  const comment = (action: string, body: string, minute: number, id = 501) =>
    ({ action, comment: { id, body, user: grace, updated_at: at(minute) }, issue: prAsIssue({ updated_at: at(minute) }), repository: web, sender: grace })
  await forward('issue_comment', comment('created', 'my token is hunter2', 1))
  const [root, reply] = await landed(2)
  // A clock far ahead would keep the comment's edit and delete out, and an ID in sync.deleted the next comment.
  for (const [id, change] of [
    [reply!.id, { set: { updated: '2099-01-01T00:00:00Z' } }],
    [root!.id, { set: { 'sync.deleted': '502' } }],
    [root!.id, { set: { 'updated.state': '2099-01-01T00:00:00Z' } }],
    [root!.id, { unset: ['updated'] }],
    [root!.id, { set: { owner: 'julian', 'review.dismissed': '9' } }],
  ] as const)
    expect(await call('POST', `/messages/${id}/labels`, change)).toMatchObject({ status: 403, body: { error: { code: 'forbidden' } } })
  expect((await call('POST', `/messages/${root!.id}/labels`, { set: { owner: 'julian' } })).status).toBe(200)

  await forward('issue_comment', comment('edited', 'my token is gone', 2))
  await vi.waitFor(async () => expect((await read())[1]!.text).toBe('my token is gone'))
  await forward('issue_comment', comment('created', 'Rotated it.', 3, 502))
  await landed(3)
  expect((await read())[0]!.labels).toMatchObject({ owner: 'julian', state: 'open' })
})

it("leaves the same labels anyone's on a message written on the board", async () => {
  const { call } = await setup()
  const { body } = await call('POST', '/messages', { channel: 'prs', text: 'mine', labels: { updated: 'monday' } })
  expect((await call('POST', `/messages/${body.message.id}/labels`, { set: { updated: 'tuesday', 'sync.note': '1' } })).status).toBe(200)
})
