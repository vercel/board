import { createHmac } from 'node:crypto'
import { createGitHubAdapter } from '@chat-adapter/github'
import { expect, it, vi } from 'vitest'
import { github, repos, type GitHubEvent } from '../src/sync/github.ts'
import type { SyncFn } from '../src/sync/fn.ts'
import type { ReceivedEvent } from '../src/sync/provider.ts'
import { BOARD_URL, caller, personToken, testBoard } from './harness.ts'

const secret = 'test-secret'
const repository = { id: 1, name: 'board', full_name: 'vercel/board', owner: { id: 2, login: 'vercel' } }
const vercel = { id: 35613825, login: 'vercel[bot]', type: 'Bot' }

function setup() {
  const adapter = createGitHubAdapter({ token: 'ghp_test', webhookSecret: secret, userName: 'acme-agents[bot]', botUserId: 1 })
  const provider = github({ adapter }, repos({ 'vercel/board': 'dev' }))
  return async (event: string, payload: unknown) => {
    const body = JSON.stringify(payload)
    const signature = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`
    const request = new Request('https://board.test/webhooks/github', {
      method: 'POST', body,
      headers: { 'content-type': 'application/json', 'x-github-event': event, 'x-github-delivery': `${event}:${Math.random()}`, 'x-hub-signature-256': signature },
    })
    const received: ReceivedEvent[] = []
    const response = await provider.receive('github', request, async (e) => void received.push(e))
    expect(response.status).toBe(200)
    return received
  }
}

const comment = (body: string, updated = '2026-10-07T19:51:48Z') => ({
  id: 77, body, user: vercel, created_at: '2026-10-07T19:51:48Z', updated_at: updated,
  html_url: 'https://github.com/vercel/board/pull/100#issuecomment-77',
})
const issue = { number: 100, title: 'slack: agents post under their own name', pull_request: { url: 'x' } }

it('syncs an edited PR comment, like the Vercel deployment comment moving from Building to Ready', async () => {
  const send = setup()
  const [created] = await send('issue_comment', { action: 'created', comment: comment('Building'), issue, repository, sender: vercel })
  expect(created?.event).toMatchObject({ kind: 'message', thread: 'github:vercel/board:100', message: '77', text: 'Building' })

  const edited = await send('issue_comment', {
    action: 'edited', comment: comment('Ready', '2026-10-07T19:53:10Z'), changes: { body: { from: 'Building' } }, issue, repository, sender: vercel,
  })
  expect(edited).toHaveLength(1)
  expect(edited[0]!.event).toMatchObject({ kind: 'edited', thread: 'github:vercel/board:100', message: '77', text: 'Ready' })
})

it('syncs a deleted PR comment', async () => {
  const send = setup()
  const deleted = await send('issue_comment', { action: 'deleted', comment: comment('Ready'), issue, repository, sender: vercel })
  expect(deleted).toHaveLength(1)
  expect(deleted[0]!.event).toMatchObject({ kind: 'deleted', thread: 'github:vercel/board:100', message: '77' })
})

it('syncs an edited inline review comment into its review thread', async () => {
  const send = setup()
  const review = { ...comment('nit: rename', '2026-10-07T19:53:10Z'), id: 88, path: 'src/index.ts', line: 3, user: { id: 42, login: 'grace', type: 'User' } }
  const edited = await send('pull_request_review_comment', {
    action: 'edited', comment: review, pull_request: { number: 100 }, repository, sender: review.user,
  })
  expect(edited[0]?.event).toMatchObject({ kind: 'edited', thread: 'github:vercel/board:100', subthread: 'github:vercel/board:100:rc:88', message: '88', text: 'nit: rename' })
})

it("ignores edits to the board's own comments, which it already has", async () => {
  const send = setup()
  const own = { ...comment('from the board', '2026-10-07T19:53:10Z'), user: { id: 1, login: 'acme-agents[bot]', type: 'Bot' } }
  expect(await send('issue_comment', { action: 'edited', comment: own, issue, repository, sender: own.user })).toEqual([])
  const theirs = { ...own, user: vercel }
  const [edited] = await send('issue_comment', { action: 'edited', comment: theirs, issue, repository, sender: vercel })
  expect(edited?.event).toMatchObject({ kind: 'edited', message: '77', text: 'from the board' })
})

/** A board that syncs `acme/web` with GitHub's own adapter, whose every read of GitHub fails. */
async function boardOn(unit: SyncFn<GitHubEvent> = repos({ 'acme/web': { pulls: 'prs', issues: 'issues' } })) {
  const get = vi.fn(async () => {
    throw new Error('GitHub was read')
  })
  const adapter = createGitHubAdapter({ token: 'ghp_test', webhookSecret: secret, userName: 'acme-agents[bot]', botUserId: 1 })
  Object.defineProperty(adapter, 'octokit', { value: { rest: { pulls: { get }, issues: { get } } } })
  const board = testBoard({ sync: { github: github({ adapter }, unit) } })
  const julian = caller(board.fetch, await personToken())
  const send = async (event: string, payload: unknown) => {
    const body = JSON.stringify(payload)
    const response = await board.fetch(new Request(`${BOARD_URL}/webhooks/github`, {
      method: 'POST', body,
      headers: {
        'content-type': 'application/json', 'x-github-event': event, 'x-github-delivery': `${event}:${Math.random()}`,
        'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`,
      },
    }))
    expect(response.status).toBe(200)
  }
  const messages = async (channel: string) =>
    (await julian('GET', `/messages?channel=${channel}`)).body.messages as { id: string; text: string; re: string | null; labels: Record<string, string>; by: { actor: string } }[]
  return { get, send, messages, julian }
}

const web = { id: 9, name: 'web', full_name: 'acme/web', owner: { id: 8, login: 'acme' } }
const grace = { id: 42, login: 'grace', type: 'User', avatar_url: 'https://avatars.githubusercontent.com/u/42?v=4' }
const ada = { id: 43, login: 'ada', type: 'User' }
const said = (id: number, body: string, more: Record<string, unknown> = {}) => ({
  id, body, user: ada, created_at: '2026-10-07T19:51:48Z', updated_at: '2026-10-07T19:51:48Z', ...more,
})

it("makes a PR's thread from the first comment's own webhook, with nothing read from GitHub", async () => {
  const { get, send, messages } = await boardOn()
  const url = 'https://github.com/acme/web/pull/7'
  await send('issue_comment', {
    action: 'created', comment: said(501, 'Can we split this?'), repository: web, sender: ada,
    issue: {
      number: 7, title: 'Cache the session', html_url: url, state: 'open', draft: true, user: grace,
      labels: [{ name: 'bug' }], assignees: [{ login: 'ada' }], pull_request: { merged_at: null },
    },
  })
  await vi.waitFor(async () => expect(await messages('prs')).toHaveLength(2))
  const [root, comment] = await messages('prs')
  expect(root).toMatchObject({
    text: `PR #7: Cache the session\n${url}`, re: null, by: { actor: 'github:user:42' },
    labels: { pr: 'acme/web#7', state: 'draft', 'tag.bug': 'bug', 'assignee.ada': 'ada' },
  })
  expect(comment).toMatchObject({ text: 'Can we split this?', re: root!.id, by: { actor: 'github:user:43' } })
  expect(get).not.toHaveBeenCalled()

  // The next comment joins the thread the first one made.
  await send('issue_comment', {
    action: 'created', comment: said(502, 'Split.', { user: grace }), repository: web, sender: grace,
    issue: { number: 7, title: 'Cache the session', html_url: url, state: 'open', user: grace, pull_request: { merged_at: null } },
  })
  await vi.waitFor(async () => expect(await messages('prs')).toHaveLength(3))
  expect((await messages('prs')).filter((message) => message.re === null)).toHaveLength(1)
  expect(get).not.toHaveBeenCalled()
})

it.each([
  ['merged', { state: 'closed', merged_at: '2026-10-07T19:40:00Z' }],
  ['closed', { state: 'closed', merged_at: null }],
  ['open', { state: 'open', merged_at: null }],
])("a review comment on a PR the board lacks makes its thread, %s as on GitHub", async (state, pull) => {
  const { get, send, messages, julian } = await boardOn()
  const url = 'https://github.com/acme/web/pull/8'
  await send('pull_request_review_comment', {
    action: 'created', repository: web, sender: ada,
    comment: said(601, 'nit: rename', { path: 'src/session.ts', line: 12 }),
    pull_request: { number: 8, title: 'Rename the store', html_url: url, user: grace, ...pull },
  })
  await vi.waitFor(async () => expect(await messages('prs')).toHaveLength(2))
  const [root, comment] = await messages('prs')
  expect(root).toMatchObject({ text: `PR #8: Rename the store\n${url}`, re: null, labels: { pr: 'acme/web#8', state } })
  expect(comment).toMatchObject({ text: 'nit: rename', re: root!.id })
  const { body } = await julian('GET', `/messages/${root!.id}`)
  expect(body.replies[0].origin).toMatchObject({ subthread: 'github:acme/web:8:rc:601', context: 'src/session.ts:12' })
  expect(get).not.toHaveBeenCalled()
})

it("makes an issue's thread from the first comment's own webhook", async () => {
  const { get, send, messages } = await boardOn()
  const url = 'https://github.com/acme/web/issues/3'
  await send('issue_comment', {
    action: 'created', comment: said(701, 'Seeing this too.'), repository: web, sender: ada,
    issue: { number: 3, title: 'Login loops', html_url: url, state: 'open', user: grace },
  })
  await vi.waitFor(async () => expect(await messages('issues')).toHaveLength(2))
  const [root, comment] = await messages('issues')
  expect(root).toMatchObject({ text: `Issue #3: Login loops\n${url}`, re: null, labels: { issue: 'acme/web#3', state: 'open' } })
  expect(comment).toMatchObject({ text: 'Seeing this too.', re: root!.id })
  expect(await messages('prs')).toHaveLength(0)
  expect(get).not.toHaveBeenCalled()
})

it('hands a sync function the PR a comment is on', async () => {
  const seen = vi.fn()
  const { send } = await boardOn(repos({ 'acme/web': seen }))
  await send('issue_comment', {
    action: 'created', comment: said(801, 'LGTM'), repository: web, sender: ada,
    issue: { number: 7, title: 'Cache the session', html_url: 'https://github.com/acme/web/pull/7', state: 'open', user: grace, pull_request: { merged_at: null } },
  })
  await vi.waitFor(() => expect(seen).toHaveBeenCalledTimes(1))
  expect(seen.mock.calls[0]![0].event).toMatchObject({
    type: 'comment', text: 'LGTM', subject: { type: 'pull_request', repo: 'acme/web', number: 7 },
    raw: { issue: { number: 7, title: 'Cache the session' } },
  })
})
